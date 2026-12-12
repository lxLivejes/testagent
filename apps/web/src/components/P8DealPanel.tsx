import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { App as AntdApp, Button, Form, Input, Popconfirm, Space, Typography } from 'antd';
import type { P8Assertion, P8DealConfig } from '@testagent/shared';
import { api } from '../api';

interface P8DealFormValues {
  txCode: string;
  /** 单一输入框：有 {{占位符}} 存为模板，否则存为完整报文 */
  payload: string;
  vars: string;
  sqls: string;
  assertions: string;
}

function parseJsonObject(raw: string | undefined, label: string): Record<string, unknown> {
  const text = (raw ?? '').trim();
  if (!text) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    throw new Error(`${label} JSON 格式错误：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label}必须是 JSON 对象`);
  }
  return value as Record<string, unknown>;
}

function parseJsonArray(raw: string | undefined, label: string): unknown[] {
  const text = (raw ?? '').trim();
  if (!text) return [];
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    throw new Error(`${label} JSON 格式错误：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!Array.isArray(value)) throw new Error(`${label}必须是 JSON 数组`);
  return value;
}

function splitLines(raw: string | undefined): string[] {
  return String(raw ?? '')
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function configToForm(config: P8DealConfig | null): P8DealFormValues {
  if (!config) {
    return { txCode: '', payload: '', vars: '', sqls: '', assertions: '[]' };
  }
  return {
    txCode: config.txCode,
    payload: config.messageTemplate ?? config.message ?? '',
    vars: Object.keys(config.vars).length ? JSON.stringify(config.vars, null, 2) : '',
    sqls: config.sqls.join('\n'),
    assertions: JSON.stringify(config.assertions, null, 2),
  };
}

function formToConfig(values: P8DealFormValues): P8DealConfig {
  const txCode = (values.txCode ?? '').trim();
  if (!txCode) throw new Error('交易码不能为空');
  const payload = (values.payload ?? '').trim();
  if (!payload) throw new Error('报文不能为空');
  const hasPlaceholder = /\{\{[^{}]+\}\}/.test(payload);

  const vars = parseJsonObject(values.vars, '变量');
  for (const [key, value] of Object.entries(vars)) {
    if (typeof value !== 'string') throw new Error(`变量 ${key} 必须是字符串`);
  }

  const assertions = parseJsonArray(values.assertions, '检查点');
  for (const item of assertions) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('每个检查点必须是对象');
    }
    const assertion = item as Record<string, unknown>;
    if (typeof assertion.path !== 'string' || !assertion.path.trim()) {
      throw new Error('检查点 path 不能为空');
    }
    if (typeof assertion.op !== 'string' || !assertion.op.trim()) {
      throw new Error('检查点 op 不能为空');
    }
    if (assertion.value === undefined) throw new Error('检查点 value 不能为空');
  }

  return {
    txCode,
    ...(hasPlaceholder ? { messageTemplate: payload } : { message: payload }),
    vars: vars as Record<string, string>,
    sqls: splitLines(values.sqls),
    assertions: assertions as P8Assertion[],
  };
}

/** P8 交易配置：全局单条，P8 运行时自动关联；变量值 / 埋数 SQL 用测试数据代入 */
export default function P8DealPanel() {
  const { message } = AntdApp.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<P8DealFormValues>();

  const settings = useQuery({
    queryKey: ['p8-deal-settings'],
    queryFn: api.p8DealSettings,
    staleTime: 60_000,
  });

  useEffect(() => {
    if (settings.data) form.setFieldsValue(configToForm(settings.data.config));
  }, [settings.data, form]);

  const save = useMutation({
    mutationFn: (values: P8DealFormValues) => api.saveP8DealSettings(formToConfig(values)),
    onSuccess: (data) => {
      message.success('已保存交易配置');
      queryClient.setQueryData(['p8-deal-settings'], data);
    },
    onError: (error: Error) => message.error('保存交易配置失败：' + error.message),
  });

  const reset = useMutation({
    mutationFn: () => api.resetP8DealSettings(),
    onSuccess: (data) => {
      message.success('已清除交易配置');
      form.setFieldsValue(configToForm(data.config));
      queryClient.setQueryData(['p8-deal-settings'], data);
    },
    onError: (error: Error) => message.error('清除交易配置失败：' + error.message),
  });

  const updatedAt =
    settings.data?.configured && settings.data.updatedAt
      ? new Date(settings.data.updatedAt).toLocaleString('zh-CN')
      : '未配置';

  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
        全局 P8 交易配置，所有 P8 用例共用。变量值可用{' '}
        <Typography.Text code>{'${parm_a}'}</Typography.Text> 或{' '}
        <Typography.Text code>{'{{parm_a}}'}</Typography.Text> 引用用例的测试数据；报文模板里的{' '}
        <Typography.Text code>{'{{body}}'}</Typography.Text> 等变量由 PI 渲染。
      </Typography.Paragraph>
      <Form form={form} layout="vertical" onFinish={(values) => save.mutate(values)}>
        <Form.Item
          name="txCode"
          label="交易码"
          rules={[{ required: true, message: '交易码不能为空' }]}
        >
          <Input placeholder="例如 LN010013" />
        </Form.Item>
        <Form.Item
          name="payload"
          label="报文 / 模板"
          extra="有 {{占位符}} 时按模板保存；没有占位符时按完整报文保存。"
          rules={[{ required: true, message: '报文不能为空' }]}
        >
          <Input.TextArea
            rows={7}
            spellCheck={false}
            placeholder="<REQUEST><user_id>{{custId}}</user_id></REQUEST>"
          />
        </Form.Item>
        <Form.Item
          name="vars"
          label="变量（JSON 对象，值均为字符串）"
          extra={'例如 {"body":"<abc>${parm_a}<abc/>"}'}
        >
          <Input.TextArea
            rows={5}
            spellCheck={false}
            placeholder={'{"body":"<abc>${parm_a}<abc/>"}'}
          />
        </Form.Item>
        <Form.Item
          name="sqls"
          label="埋数 SQL（每行一条，可空）"
          extra="支持 ${parm_a} / ${custId}；执行时按用例测试数据代入。"
        >
          <Input.TextArea
            rows={4}
            spellCheck={false}
            placeholder={'DELETE FROM t WHERE k = 1\nINSERT INTO t (k) VALUES (1)'}
          />
        </Form.Item>
        <Form.Item
          name="assertions"
          label="检查点（JSON 数组，可空）"
          extra={'例如 [{"path":"//result_code","op":"eq","value":"0000","desc":"返回码成功"}]'}
        >
          <Input.TextArea rows={5} spellCheck={false} placeholder="[]" />
        </Form.Item>
        <Space>
          <Button type="primary" htmlType="submit" loading={save.isPending}>
            保存
          </Button>
          <Popconfirm
            title="清除交易配置？"
            description="清除后 P8 运行会因缺少交易配置而失败。"
            okText="清除"
            onConfirm={() => reset.mutate()}
          >
            <Button loading={reset.isPending} disabled={!settings.data?.configured}>
              清除配置
            </Button>
          </Popconfirm>
          <Typography.Text type="secondary">当前状态：{updatedAt}</Typography.Text>
        </Space>
      </Form>
    </>
  );
}
