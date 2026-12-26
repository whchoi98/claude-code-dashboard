import * as cdk from 'aws-cdk-lib'
import { Construct } from 'constructs'
import * as ec2 from 'aws-cdk-lib/aws-ec2'
import * as ecs from 'aws-cdk-lib/aws-ecs'
import * as ecr_assets from 'aws-cdk-lib/aws-ecr-assets'
import * as acm from 'aws-cdk-lib/aws-certificatemanager'
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2'
import * as cf from 'aws-cdk-lib/aws-cloudfront'
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins'
import * as wafv2 from 'aws-cdk-lib/aws-wafv2'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as logs from 'aws-cdk-lib/aws-logs'
import * as lambda from 'aws-cdk-lib/aws-lambda'
import * as secrets from 'aws-cdk-lib/aws-secretsmanager'
import * as s3 from 'aws-cdk-lib/aws-s3'
import * as athena from 'aws-cdk-lib/aws-athena'
import * as path from 'path'
import * as fs from 'fs'

interface Props extends cdk.StackProps {
  vpc: ec2.IVpc
  archiveBucket: s3.IBucket
  athenaWorkGroup: athena.CfnWorkGroup
  analyticsSecretName: string
  /**
   * Optional Admin API key secret (sk-ant-admin01-...) for Usage & Cost and
   * Claude Code Admin Analytics endpoints. When set, the Cost page is enabled.
   */
  adminSecretName?: string
  /**
   * Optional Compliance API key secret (sk-ant-api01-... with Compliance scope)
   * for /v1/compliance/* audit endpoints. When set, the Audit page is enabled.
   */
  complianceSecretName?: string
  bedrockModelId: string
  /**
   * AWS-managed prefix list for `com.amazonaws.global.cloudfront.origin-facing`.
   * When provided, the ALB SG is restricted to CloudFront IPs only — traffic that
   * skips CloudFront (hits the ALB DNS directly) is blocked.
   *
   * ap-northeast-2: pl-22a6434b   us-east-1: pl-3b927c52   eu-west-1: pl-4fa04526
   * Look up with:
   *   aws ec2 describe-managed-prefix-lists \
   *     --filters Name=prefix-list-name,Values=com.amazonaws.global.cloudfront.origin-facing
   */
  cloudfrontPrefixListId?: string
  /**
   * Secrets Manager secret (plaintext string, same region) holding the
   * `X-Origin-Verify` value CloudFront sends to the ALB and the listener rule
   * requires. Default `ccd/cloudfront-origin-verify`; override via
   * `--context originVerifySecretName=...` (bin/app.ts).
   */
  originVerifySecretName?: string
}

/** Header CloudFront adds to every origin request; the ALB forwards only when it matches. */
const ORIGIN_VERIFY_HEADER = 'X-Origin-Verify'

export class ComputeStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: Props) {
    super(scope, id, props)

    const analyticsSecret = new secrets.Secret(this, 'AnalyticsSecret', {
      secretName: props.analyticsSecretName,
      description: 'Claude Enterprise Analytics API key (sk-ant-api01-...)',
    })

    const adminSecret = props.adminSecretName
      ? secrets.Secret.fromSecretNameV2(this, 'AdminSecret', props.adminSecretName)
      : undefined
    const complianceSecret = props.complianceSecretName
      ? secrets.Secret.fromSecretNameV2(this, 'ComplianceSecret', props.complianceSecretName)
      : undefined
    // Org2 (multi-org contract 2026-07-21): the second org's Analytics key
    // (secret `ccd/analytics-key-2`). Same conditional pattern as adminSecret/
    // complianceSecret, but gated on the `enableOrg2` CDK context flag
    // (`--context enableOrg2=true`, default OFF) so deploys succeed before
    // the secret exists in Secrets Manager.
    const enableOrg2Ctx = this.node.tryGetContext('enableOrg2')
    const analyticsSecret2 = (enableOrg2Ctx === true || enableOrg2Ctx === 'true')
      ? secrets.Secret.fromSecretNameV2(this, 'AnalyticsSecret2', `${props.analyticsSecretName}-2`)
      : undefined
    // Identity-aware masking (ADR-0020): the server verifies the ccd_id
    // Cognito ID-token cookie itself, which needs the pool id + client id.
    // Both come from the SAME ccd/cognito-config secret the edge build reads
    // (single source of truth); clientSecret is deliberately NOT injected —
    // JWT verification only needs public identifiers.
    // COMPLETE ARN on purpose: the name ends in hyphen+6 chars ('-config'),
    // which fromSecretNameV2's partial ARN mis-parses as the Secrets Manager
    // random suffix (CDK's own docstring: "If your secret name ends with a
    // hyphen and 6 characters, you should always use fromSecretCompleteArn()
    // to avoid potential AccessDeniedException") — the review caught this
    // before it broke task startup. The account comes from the stack env
    // (CDK_DEFAULT_ACCOUNT), as for the us-east-1 alias cert below, so no
    // account id is committed.
    const cognitoConfigSecret = secrets.Secret.fromSecretCompleteArn(
      this, 'CognitoConfigSecret',
      `arn:aws:secretsmanager:ap-northeast-2:${this.account}:secret:ccd/cognito-config-SGUykq`,
    )
    // Origin lock, layer 2 (layer 1 = the CloudFront prefix list on the ALB SG,
    // which admits ALL of CloudFront, i.e. any other account's distribution too):
    // CloudFront sends X-Origin-Verify and the ALB forwards only on a match. The
    // value lives only in Secrets Manager and reaches both sides as a
    // CloudFormation dynamic reference, so it never lands in the template or git.
    // Referenced by NAME, not via fromSecretNameV2().secretValue: that renders a
    // partial ARN, and the default name ends in '-verify' (hyphen + 6 chars),
    // which Secrets Manager can mis-parse as the random suffix — the same trap as
    // ccd/cognito-config above. A full ARN is impossible until the secret exists.
    const originVerifySecretName = props.originVerifySecretName ?? 'ccd/cloudfront-origin-verify'
    const originVerifyValue = cdk.SecretValue.secretsManager(originVerifySecretName).unsafeUnwrap()

    const cluster = new ecs.Cluster(this, 'Cluster', {
      vpc: props.vpc,
      containerInsights: true,
    })

    const logGroup = new logs.LogGroup(this, 'Logs', {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    })

    const image = new ecr_assets.DockerImageAsset(this, 'Image', {
      directory: path.join(__dirname, '../../'),
      platform: ecr_assets.Platform.LINUX_ARM64, // Matches Fargate ARM64 runtime
    })

    const taskDef = new ecs.FargateTaskDefinition(this, 'TaskDef', {
      cpu: 512,
      memoryLimitMiB: 1024,
      runtimePlatform: {
        cpuArchitecture: ecs.CpuArchitecture.ARM64,
        operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
      },
    })
    const container = taskDef.addContainer('app', {
      image: ecs.ContainerImage.fromDockerImageAsset(image),
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'app', logGroup }),
      environment: {
        AWS_REGION: cdk.Stack.of(this).region,
        BEDROCK_MODEL_ID: props.bedrockModelId,
        ARCHIVE_S3_BUCKET: props.archiveBucket.bucketName,
        ATHENA_WORKGROUP: props.athenaWorkGroup.name!,
        ATHENA_DATABASE: 'claude_code_analytics',
        ATHENA_OUTPUT_LOCATION: `s3://${props.archiveBucket.bucketName}/athena-results/`,
        NODE_ENV: 'production',
        PORT: '8080',
        // Org display names for the sidebar switcher (server/orgs.js orgList) —
        // the Anthropic API exposes no org name, so they live here.
        CCD_ORG_LABEL: 'aws-v-team',
        CCD_ORG2_LABEL: 'aws-kor-team',
      },
      secrets: {
        ANTHROPIC_ANALYTICS_KEY: ecs.Secret.fromSecretsManager(analyticsSecret),
        ...(adminSecret
          ? { ANTHROPIC_ADMIN_KEY_ADMIN: ecs.Secret.fromSecretsManager(adminSecret) }
          : {}),
        ...(complianceSecret
          ? { ANTHROPIC_COMPLIANCE_KEY: ecs.Secret.fromSecretsManager(complianceSecret) }
          : {}),
        ...(analyticsSecret2
          ? { ANTHROPIC_ANALYTICS_KEY_2: ecs.Secret.fromSecretsManager(analyticsSecret2) }
          : {}),
        COGNITO_USER_POOL_ID: ecs.Secret.fromSecretsManager(cognitoConfigSecret, 'userPoolId'),
        COGNITO_CLIENT_ID: ecs.Secret.fromSecretsManager(cognitoConfigSecret, 'clientId'),
      },
      healthCheck: {
        command: ['CMD-SHELL', 'node -e "fetch(\'http://localhost:8080/api/health\').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"'],
        interval: cdk.Duration.seconds(30),
        timeout: cdk.Duration.seconds(10),
        retries: 3,
        startPeriod: cdk.Duration.seconds(60),
      },
    })
    container.addPortMappings({ containerPort: 8080 })

    // IAM: Bedrock (foundation models + inference profiles), Athena (workgroup), Glue (catalog), S3 (bucket).
    const account = cdk.Stack.of(this).account
    taskDef.taskRole.addToPrincipalPolicy(new iam.PolicyStatement({
      actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
      resources: [
        // Foundation models (any region, all Anthropic)
        `arn:aws:bedrock:*::foundation-model/anthropic.*`,
        // Cross-region inference profiles (global / apac / us / eu)
        `arn:aws:bedrock:*:${account}:inference-profile/global.anthropic.*`,
        `arn:aws:bedrock:*:${account}:inference-profile/apac.anthropic.*`,
        `arn:aws:bedrock:*:${account}:inference-profile/us.anthropic.*`,
        `arn:aws:bedrock:*:${account}:inference-profile/eu.anthropic.*`,
      ],
    }))
    props.archiveBucket.grantReadWrite(taskDef.taskRole)
    taskDef.taskRole.addToPrincipalPolicy(new iam.PolicyStatement({
      actions: [
        'athena:StartQueryExecution', 'athena:GetQueryExecution',
        'athena:GetQueryResults', 'athena:StopQueryExecution',
      ],
      resources: [
        `arn:aws:athena:${cdk.Stack.of(this).region}:${account}:workgroup/${props.athenaWorkGroup.name}`,
      ],
    }))
    taskDef.taskRole.addToPrincipalPolicy(new iam.PolicyStatement({
      actions: ['glue:GetTable', 'glue:GetTables', 'glue:GetDatabase', 'glue:GetPartitions'],
      resources: ['*'],
    }))

    const service = new ecs.FargateService(this, 'Service', {
      cluster,
      taskDefinition: taskDef,
      desiredCount: 2,
      assignPublicIp: false,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      circuitBreaker: { rollback: true },
      healthCheckGracePeriod: cdk.Duration.seconds(90),
    })
    service.autoScaleTaskCount({ minCapacity: 2, maxCapacity: 6 }).scaleOnCpuUtilization('Cpu', {
      targetUtilizationPercent: 60,
    })

    // Public ALB in front of the service.
    // Security Group is created empty (open: false on the listener); we add the
    // CloudFront prefix list rule below so only CloudFront can reach the ALB.
    const alb = new elbv2.ApplicationLoadBalancer(this, 'Alb', {
      vpc: props.vpc,
      internetFacing: true,
    })

    if (props.cloudfrontPrefixListId) {
      alb.connections.allowFrom(
        ec2.Peer.prefixList(props.cloudfrontPrefixListId),
        ec2.Port.tcp(80),
        'CloudFront origin-facing prefix list only',
      )
    } else {
      // Fallback: unrestricted (dev/staging only). Warn via stack annotation.
      alb.connections.allowFromAnyIpv4(ec2.Port.tcp(80), 'Unrestricted HTTP (no CF prefix list set)')
      cdk.Annotations.of(this).addWarning(
        'ALB is open to 0.0.0.0/0 because `cloudfrontPrefixListId` was not supplied. ' +
        'Supply the managed prefix list for CloudFront origin-facing to lock ALB to CloudFront traffic only.',
      )
    }

    // Default = 403; only requests carrying the CloudFront origin header reach
    // the service. Every forwarding rule MUST carry the X-Origin-Verify
    // condition. Priority 100: an out-of-band rule (2026-11-11 live hardening)
    // may still sit at 50000 on the live listener — avoid that number.
    const listener = alb.addListener('Http', {
      port: 80,
      open: false,
      defaultAction: elbv2.ListenerAction.fixedResponse(403, { contentType: 'text/plain', messageBody: 'Forbidden' }),
    })
    // Same 'Svc' id as the former default forward, so the target group keeps
    // its logical id (AlbHttpSvcGroup…); the new rule is AlbHttpSvcRule….
    const svcTargetGroup = listener.addTargets('Svc', {
      priority: 100,
      conditions: [elbv2.ListenerCondition.httpHeader(ORIGIN_VERIFY_HEADER, [originVerifyValue])],
      port: 8080,
      targets: [service.loadBalancerTarget({ containerName: 'app', containerPort: 8080 })],
      healthCheck: {
        path: '/api/health',
        healthyHttpCodes: '200',
        interval: cdk.Duration.seconds(30),
        timeout: cdk.Duration.seconds(10),
        healthyThresholdCount: 2,
      },
      deregistrationDelay: cdk.Duration.seconds(30),
    })

    // Regional WAF on the ALB (same region as ALB; no cross-region needed)
    const webAcl = new wafv2.CfnWebACL(this, 'WebAcl', {
      defaultAction: { allow: {} },
      scope: 'REGIONAL',
      visibilityConfig: {
        cloudWatchMetricsEnabled: true, metricName: 'ccdWaf', sampledRequestsEnabled: true,
      },
      rules: [
        {
          name: 'AWSManagedCommon', priority: 1, overrideAction: { none: {} },
          statement: {
            managedRuleGroupStatement: {
              vendorName: 'AWS',
              name: 'AWSManagedRulesCommonRuleSet',
              // CommonRuleSet's `SizeRestrictions_BODY` blocks any request
              // body > 8 KB, which kills CSV uploads at /api/cost/upload.
              // Downgrade that one sub-rule to COUNT so it is still logged
              // (for observability) but no longer blocks. Every other rule
              // in the set (XSS, SQLi, LFI/RFI, bad UA, etc.) stays active.
              // Upload path safety is preserved by:
              //   - Cognito + Lambda@Edge auth gate
              //   - multer server-side 25 MB cap + .csv ext + schema check
              ruleActionOverrides: [
                { name: 'SizeRestrictions_BODY', actionToUse: { count: {} } },
              ],
            },
          },
          visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: 'common', sampledRequestsEnabled: true },
        },
        {
          name: 'AWSManagedKnownBadInputs', priority: 2, overrideAction: { none: {} },
          statement: { managedRuleGroupStatement: { vendorName: 'AWS', name: 'AWSManagedRulesKnownBadInputsRuleSet' } },
          visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: 'knownBad', sampledRequestsEnabled: true },
        },
        {
          name: 'RateLimit', priority: 3, action: { block: {} },
          statement: { rateBasedStatement: { limit: 2000, aggregateKeyType: 'IP' } },
          visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: 'rate', sampledRequestsEnabled: true },
        },
      ],
    })
    new wafv2.CfnWebACLAssociation(this, 'WebAclAssoc', {
      resourceArn: alb.loadBalancerArn,
      webAclArn: webAcl.attrArn,
    })

    // ─── Lambda@Edge: Cognito authentication ─────────────────────────────
    // 4 viewer-request functions packaged from `infra/edge/dist/` — produced
    // by `npm run build:edge` which injects the Cognito client secret from
    // Secrets Manager into `_shared.js`. `dist/` is gitignored; the source
    // handlers + template live one directory up and are committed.
    const edgeDistDir = path.join(__dirname, '../edge/dist')
    const sharedPath = path.join(edgeDistDir, '_shared.js')
    if (!fs.existsSync(sharedPath)) {
      throw new Error(
        `[ComputeStack] ${sharedPath} is missing. Run \`npm run build:edge\` from the repo root before \`cdk synth\`/\`cdk deploy\` ` +
        `— it reads ccd/cognito-config from Secrets Manager and generates the dist/ bundle.`,
      )
    }
    const edgeCode = lambda.Code.fromAsset(edgeDistDir)

    const mkEdgeFn = (id: string, handler: string) =>
      new cf.experimental.EdgeFunction(this, id, {
        runtime: lambda.Runtime.NODEJS_20_X,
        handler,
        code: edgeCode,
        memorySize: 128,
        timeout: cdk.Duration.seconds(5),
      })

    const checkAuth   = mkEdgeFn('CheckAuthEdgeFn',   'check-auth.handler')
    const parseAuth   = mkEdgeFn('ParseAuthEdgeFn',   'parse-auth.handler')
    const refreshAuth = mkEdgeFn('RefreshAuthEdgeFn', 'refresh-auth.handler')
    const signOut     = mkEdgeFn('SignOutEdgeFn',     'sign-out.handler')

    const asVR = (fn: cf.experimental.EdgeFunction) => ({
      edgeLambdas: [{
        functionVersion: fn.currentVersion,
        eventType: cf.LambdaEdgeEventType.VIEWER_REQUEST,
      }],
    })

    const albOrigin = new origins.LoadBalancerV2Origin(alb, {
      protocolPolicy: cf.OriginProtocolPolicy.HTTP_ONLY,
      httpPort: 80,
      // Default 30s cut off cold /cost/groups fetches (the rbac dimension
      // runs 12.8–30s upstream). The keep-warm cache makes these rare, but a
      // genuinely cold 30-day window must be allowed to finish.
      readTimeout: cdk.Duration.seconds(60),
      // Shared secret the ALB listener rule requires (see originVerifyValue).
      // A deploy without it would make every origin request hit the 403 default.
      customHeaders: { [ORIGIN_VERIFY_HEADER]: originVerifyValue },
    })
    const baseBehavior: cf.BehaviorOptions = {
      origin: albOrigin,
      viewerProtocolPolicy: cf.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      allowedMethods: cf.AllowedMethods.ALLOW_ALL,
      cachePolicy: cf.CachePolicy.CACHING_DISABLED,
      originRequestPolicy: cf.OriginRequestPolicy.ALL_VIEWER,
      responseHeadersPolicy: cf.ResponseHeadersPolicy.SECURITY_HEADERS,
    }

    // CloudFront in front of the ALB — TLS termination + security headers + HTTP/3.
    // Default behavior runs check-auth (redirects unauth'd users to Cognito).
    // /parseauth, /refreshauth, /signout run their respective handlers which
    // return 302s directly — the origin is never actually hit for those paths.
    const distribution = new cf.Distribution(this, 'Cdn', {
      defaultBehavior: { ...baseBehavior, ...asVR(checkAuth) },
      additionalBehaviors: {
        '/parseauth':   { ...baseBehavior, ...asVR(parseAuth) },
        '/refreshauth': { ...baseBehavior, ...asVR(refreshAuth) },
        '/signout':     { ...baseBehavior, ...asVR(signOut) },
        // Vite assets are content-hashed (index-<hash>.js) — edge-cache them
        // (CACHING_OPTIMIZED also enables gzip/brotli, which the
        // CACHING_DISABLED policy on the dynamic behaviors cannot do). The
        // check-auth viewer function still runs on every request, so caching
        // does not bypass Cognito. A deploy mints new hashes = new URLs, so
        // stale-asset invalidation is never needed for this path.
        '/assets/*':    { ...baseBehavior, ...asVR(checkAuth), cachePolicy: cf.CachePolicy.CACHING_OPTIMIZED },
      },
      // Alias domains + the us-east-1 *.whchoi.net ACM cert MUST live here in
      // CDK: they were originally added in the console, and the 2026-07-12
      // readTimeout deploy's CloudFormation update silently stripped them
      // (ERR_CERT_COMMON_NAME_INVALID on c4e.whchoi.net). Everything CFN
      // manages must be declared in the template, or the next deploy reverts
      // it — same trap as the Cognito callback URLs noted in infra/CLAUDE.md.
      domainNames: ['ccdashboard.whchoi.net', 'c4e.whchoi.net'],
      certificate: acm.Certificate.fromCertificateArn(
        this, 'AliasCert',
        `arn:aws:acm:us-east-1:${this.account}:certificate/7d53182a-2a2a-4225-a319-4f94030561b7`,
      ),
      minimumProtocolVersion: cf.SecurityPolicyProtocol.TLS_V1_2_2021,
      httpVersion: cf.HttpVersion.HTTP2_AND_3,
      comment: 'Claude Code Dashboard',
    })
    // CloudFront changes only after the header rule exists: the ALB accepts the
    // value before CloudFront sends it, and a failed listener/rule update rolls
    // back before CloudFront is touched (no rollback can strip the header).
    distribution.node.addDependency(svcTargetGroup.loadBalancerAttached)

    new cdk.CfnOutput(this, 'AlbDns', { value: alb.loadBalancerDnsName })
    new cdk.CfnOutput(this, 'DashboardUrl', { value: `https://${distribution.domainName}` })
    new cdk.CfnOutput(this, 'AnalyticsSecretArn', { value: analyticsSecret.secretArn })
    new cdk.CfnOutput(this, 'AnalyticsSecretName', { value: analyticsSecret.secretName })
  }
}
