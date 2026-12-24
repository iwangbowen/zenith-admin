import { JsonEditor } from '@/components/JsonEditor';
import { JsonBlock } from '@/components/JsonBlock';
import { useEffect, useMemo, useRef, useState } from 'react';
import { optionalNumberField, usePageSearch } from '@/lib/page-search';
import {
  Banner,
  Button,
  Card,
  Col,
  Form,
  Row,
  Select,
  Space,
  Tag,
  TextArea,
  Toast,
  Typography,
} from '@douyinfe/semi-ui';
import { Play } from 'lucide-react';
import { enumValueOf } from '@zenith/shared/core';
import { OPEN_API_DEBUG_METHODS, openGatewayContract } from '@zenith/shared/open-platform';
import type { OpenApiDebugResult } from '@zenith/shared/open-platform';
import { urlOf } from '@/lib/contract-query';
import { useDebugEndpoints, useDebugMyApp, useMyAppListAll } from '@/hooks/queries/developer-apps';
import { ResetButton } from '@/components/toolbar-controls';

const { Paragraph, Text, Title } = Typography;

/** 端点下拉的选中值：`METHOD 完整路径`，默认选中连通性测试 */
const DEFAULT_ENDPOINT_KEY = `${openGatewayContract.ping.method.toUpperCase()} ${urlOf(openGatewayContract.ping)}`;

function prettyJson(value: string): string {
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}

const apiDebugSearch = {
  appId: optionalNumberField({ integer: true, positive: true }),
};

export default function ApiDebugConsolePage() {
  const pageSearch = usePageSearch(apiDebugSearch);
  const appListQuery = useMyAppListAll();
  const endpointsQuery = useDebugEndpoints();
  const debugMutation = useDebugMyApp();
  const apps = useMemo(() => appListQuery.data ?? [], [appListQuery.data]);
  const linkedAppId = pageSearch.values.appId;
  const appId = linkedAppId === undefined ? apps[0]?.id : apps.find((app) => app.id === linkedAppId)?.id;
  // 端点目录来自服务端（按实际注册的开放路由派生），新增开放端点后调试台自动可见
  const endpoints = useMemo(() => endpointsQuery.data ?? [], [endpointsQuery.data]);
  const [endpointKey, setEndpointKey] = useState<string>(DEFAULT_ENDPOINT_KEY);
  const [pathParams, setPathParams] = useState('');
  const [queryText, setQueryText] = useState('{\n  "message": "hello"\n}');
  const [bodyText, setBodyText] = useState('{\n  "message": "hello from debug console"\n}');
  const [debugResult, setResult] = useState<{
    appId: number;
    endpointKey: string;
    response: OpenApiDebugResult;
  } | null>(null);
  const requestSeqRef = useRef(0);
  const invalidateResult = () => {
    requestSeqRef.current += 1;
    setResult(null);
  };
  const result =
    debugResult && debugResult.appId === appId && debugResult.endpointKey === endpointKey ? debugResult.response : null;

  // 地址栏 appId 被外部导航（前进 / 后退 / 深链）改变时，也要清掉旧响应与进行中的请求结果
  useEffect(() => {
    requestSeqRef.current += 1;
    setResult(null);
  }, [appId]);

  const endpoint = useMemo(
    () => endpoints.find((item) => `${item.method} ${item.path}` === endpointKey) ?? endpoints[0],
    [endpoints, endpointKey],
  );
  const method = endpoint?.method ?? 'GET';
  const hasPathParams = /\{[^}]+\}/.test(endpoint?.path ?? '');
  const supportsBody = method === 'POST' || method === 'PUT';

  const reset = () => {
    invalidateResult();
    setEndpointKey(DEFAULT_ENDPOINT_KEY);
    setPathParams('');
    setQueryText('{\n  "message": "hello"\n}');
    setBodyText('{\n  "message": "hello from debug console"\n}');
  };

  const execute = async () => {
    if (!appId) {
      Toast.warning('请先选择应用');
      return;
    }
    if (!endpoint) {
      Toast.warning('请选择调试端点');
      return;
    }
    const debugMethod = enumValueOf(OPEN_API_DEBUG_METHODS, method);
    if (!debugMethod) {
      Toast.warning(`调试台暂不支持 ${method} 请求`);
      return;
    }
    // 路径参数（如 /cms/contents/{id}）由使用者填入实际值后替换
    let resolvedPath = endpoint.path;
    if (hasPathParams) {
      const values = pathParams
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const placeholders = endpoint.path.match(/\{[^}]+\}/g) ?? [];
      if (values.length !== placeholders.length) {
        Toast.error(`该端点需要 ${placeholders.length} 个路径参数：${placeholders.join('、')}`);
        return;
      }
      placeholders.forEach((placeholder, index) => {
        resolvedPath = resolvedPath.replace(placeholder, encodeURIComponent(values[index]));
      });
    }
    let query: Record<string, string> | undefined;
    let body: unknown;
    let parsedQuery: unknown;
    try {
      parsedQuery = queryText.trim() ? (JSON.parse(queryText) as unknown) : undefined;
      body = supportsBody && bodyText.trim() ? JSON.parse(bodyText) : undefined;
    } catch {
      Toast.error('Query 与 Body 必须是合法 JSON');
      return;
    }
    if (parsedQuery !== undefined) {
      if (typeof parsedQuery !== 'object' || parsedQuery === null || Array.isArray(parsedQuery)) {
        Toast.error('Query JSON 必须是键值对象');
        return;
      }
      const entries = Object.entries(parsedQuery as Record<string, unknown>);
      // 嵌套对象/数组无法拍扁为查询参数，显式拦截而非发出 "[object Object]"
      if (entries.some(([, value]) => value !== null && typeof value === 'object')) {
        Toast.error('Query 值必须是字符串/数字/布尔，嵌套对象请拆为多个参数');
        return;
      }
      query = Object.fromEntries(entries.map(([key, value]) => [key, String(value)]));
    }
    const requestSeq = ++requestSeqRef.current;
    const requestAppId = appId;
    const requestEndpointKey = endpointKey;
    setResult(null);
    try {
      const response = await debugMutation.mutateAsync({
        params: { id: appId },
        body: { method: debugMethod, path: resolvedPath, query, body },
      });
      if (requestSeqRef.current === requestSeq) {
        setResult({ appId: requestAppId, endpointKey: requestEndpointKey, response });
      }
    } catch {
      // 请求层已 Toast 报错；仅当前请求失败时清空结果，避免旧请求清掉新响应
      if (requestSeqRef.current === requestSeq) setResult(null);
    }
  };

  return (
    <div className="page-container">
      <Banner
        type="info"
        description="调试请求由服务端代签并发送到开放网关，不会在浏览器中暴露 AppSecret。沙箱应用不会消耗生产配额。"
        style={{ marginBottom: 16 }}
      />
      <Row gutter={16}>
        <Col xs={24} md={10}>
          <Card
            title={
              <Title heading={6} style={{ margin: 0 }}>
                构造请求
              </Title>
            }
          >
            <Form labelPosition="left" labelWidth={90}>
              <Select
                prefix="应用"
                placeholder="选择应用"
                value={appId}
                onChange={(value) => {
                  invalidateResult();
                  pageSearch.set({ appId: Number(value) }, { replace: true });
                }}
                optionList={apps.map((app) => ({
                  value: app.id,
                  label: `${app.name}（${app.environment === 'sandbox' ? '沙箱' : '生产'}）`,
                }))}
                loading={appListQuery.isFetching}
                style={{ width: '100%', marginBottom: 16 }}
              />
              <Select
                prefix="端点"
                value={endpointKey}
                onChange={(value) => {
                  invalidateResult();
                  setEndpointKey(value as string);
                  setPathParams('');
                }}
                optionList={endpoints.map((item) => ({
                  value: `${item.method} ${item.path}`,
                  label: `${item.method} ${item.path}${item.summary ? ` · ${item.summary}` : ''}`,
                }))}
                loading={endpointsQuery.isFetching}
                filter
                style={{ width: '100%', marginBottom: 16 }}
              />
              {endpoint?.scope && (
                <div style={{ marginBottom: 16 }}>
                  <Text type="tertiary" size="small">
                    所需 scope：
                  </Text>
                  <Tag size="small" color="blue" style={{ marginLeft: 6 }}>
                    {endpoint.scope}
                  </Tag>
                </div>
              )}
              {hasPathParams && (
                <div style={{ marginBottom: 16 }}>
                  <Text strong>路径参数</Text>
                  <Text type="tertiary" size="small" style={{ display: 'block', marginTop: 2 }}>
                    按顺序填写 {endpoint?.path.match(/\{[^}]+\}/g)?.join('、')}，多个用英文逗号分隔
                  </Text>
                  <TextArea value={pathParams} onChange={setPathParams} rows={1} style={{ marginTop: 6 }} />
                </div>
              )}
              <div style={{ marginBottom: 16 }}>
                <Text strong>Query JSON</Text>
                <JsonEditor
                  value={queryText}
                  onChange={setQueryText}
                  height={140}
                  aria-label="Query JSON"
                  style={{ marginTop: 6 }}
                />
              </div>
              {supportsBody && (
                <div style={{ marginBottom: 16 }}>
                  <Text strong>Body JSON</Text>
                  <JsonEditor
                    value={bodyText}
                    onChange={setBodyText}
                    height={180}
                    aria-label="Body JSON"
                    style={{ marginTop: 6 }}
                  />
                </div>
              )}
              <Space style={{ marginTop: 8 }}>
                <Button
                  type="primary"
                  icon={<Play size={14} />}
                  loading={debugMutation.isPending}
                  onClick={() => void execute()}
                >
                  发送请求
                </Button>
                <ResetButton onClick={reset} />
              </Space>
            </Form>
          </Card>
        </Col>
        <Col xs={24} md={14}>
          <Card
            title={
              <Title heading={6} style={{ margin: 0 }}>
                响应与签名过程
              </Title>
            }
          >
            {!result ? (
              <div style={{ padding: '56px 0', textAlign: 'center' }}>
                <Text type="tertiary">发送请求后将在这里展示网关响应与待签名串</Text>
              </div>
            ) : (
              <>
                <Space wrap style={{ marginBottom: 12 }}>
                  <Tag color={result.statusCode < 400 ? 'green' : 'red'}>{result.statusCode}</Tag>
                  <Tag>{result.method}</Tag>
                  <Text>{result.durationMs} ms</Text>
                </Space>
                <Text strong>请求地址</Text>
                <Paragraph
                  copyable
                  style={{ wordBreak: 'break-all', padding: 8, background: 'var(--semi-color-fill-0)' }}
                >
                  {result.requestUrl}
                </Paragraph>
                <Text strong copyable={{ content: JSON.stringify(result.requestHeaders, null, 2) }}>
                  请求头
                </Text>
                <JsonBlock value={result.requestHeaders} maxHeight={180} />
                {result.stringToSign && (
                  <>
                    <Text strong>待签名串</Text>
                    <Paragraph
                      copyable
                      style={{
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-all',
                        padding: 8,
                        background: 'var(--semi-color-fill-0)',
                        maxHeight: 180,
                        overflow: 'auto',
                      }}
                    >
                      {result.stringToSign}
                    </Paragraph>
                  </>
                )}
                {Object.keys(result.responseHeaders).length > 0 && (
                  <>
                    <Text strong copyable={{ content: JSON.stringify(result.responseHeaders, null, 2) }}>
                      响应头
                    </Text>
                    <JsonBlock value={result.responseHeaders} maxHeight={180} />
                  </>
                )}
                <Text strong copyable={{ content: prettyJson(result.responseBody) }}>
                  响应体
                </Text>
                <JsonBlock value={prettyJson(result.responseBody)} maxHeight={320} />
              </>
            )}
          </Card>
        </Col>
      </Row>
    </div>
  );
}
