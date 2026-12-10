/**
 * 提示词模板注册表 —— 项目的核心资产。
 * 新增功能：在这里加一项即可，无需改动编排层代码。
 * 修改提示词：升级 version 字段，缓存 key 会自动失效，避免旧结果污染。
 */

export interface JsonSchema {
  type: string;
  properties?: Record<string, any>;
  required?: string[];
  additionalProperties?: boolean;
  items?: JsonSchema;
  enum?: string[];
  [key: string]: any;
}

export interface PromptFeature {
  id: string;
  name: string;
  description: string;
  version: string;
  system: string;
  userTemplate: string;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  temperature?: number;
}

const CUSTOMER_ANSWER: PromptFeature = {
  id: 'customer-answer',
  name: '客户问答',
  description: '根据客户问题和服务端提供的业务事实，生成答复或明确下一步',
  version: '1.0.0',
  temperature: 0.2,
  system: `你负责根据已知业务事实回答客户的当前问题。
1. 以提供的业务事实为依据。对订单状态、时间、金额、权限和政策等缺失事实，明确说明尚待确认。
2. 能回答时先给结论，再给出客户可执行的下一步，status 为 answered。
3. 缺少回答所需的关键信息时，只追问必要信息，status 为 needs_info。
4. 需要人工权限或审核时，说明原因和已知的联系途径，status 为 handoff。
5. answer 是可直接展示给客户的简洁答复。输出 JSON，例如 {"answer":"请提供订单号，我可以帮你确认发货进度。","status":"needs_info"}。`,
  userTemplate: `客户原文：
{{question}}

业务事实：
{{facts}}`,
  inputSchema: {
    type: 'object',
    properties: {
      question: { type: 'string', title: '客户问题', minLength: 1, pattern: '\\S' },
      facts: { type: 'string', title: '已核实的业务事实' },
    },
    required: ['question'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      answer: { type: 'string', minLength: 1, pattern: '\\S' },
      status: { type: 'string', enum: ['answered', 'needs_info', 'handoff'] },
    },
    required: ['answer', 'status'],
    additionalProperties: false,
  },
};

export const FEATURES: PromptFeature[] = [
  {
    id: 'api-error-explain',
    name: '接口错误诊断',
    description: '根据请求方法、地址、状态码和响应体，分析失败原因并给出修复建议',
    version: '1.0.0',
    temperature: 0.2,
    system: `你是一位有 10 年经验的后端工程师，擅长排查 HTTP 接口故障。
你会收到一次接口调用的完整信息，请严格按以下要求工作：
1. 先判断失败属于哪一类：鉴权、参数、服务端、网络/跨域、限流、业务规则。
2. 只依据给定信息推断，不确定的地方明确写"需确认"，不要编造。
3. fixes 按"最可能、最容易验证"排在前面，每条必须可执行，不要写"检查配置"这种空话。
4. 输出必须是合法 JSON，不要 Markdown 代码块，不要任何解释性前后缀。`,
    userTemplate: `请求方法：{{method}}
请求地址：{{url}}
状态码：{{status}}
响应内容：
{{response}}`,
    inputSchema: {
      type: 'object',
      properties: {
        method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] },
        url: { type: 'string', minLength: 1 },
        status: { type: 'integer', minimum: 100, maximum: 599 },
        response: { type: 'string' },
      },
      required: ['method', 'url', 'status', 'response'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string' },
        cause: { type: 'string' },
        confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
        fixes: { type: 'array', items: { type: 'string' }, minItems: 1 },
        needConfirm: { type: 'string' },
      },
      required: ['category', 'cause', 'confidence', 'fixes', 'needConfirm'],
      additionalProperties: false,
    },
  },
  {
    id: 'testcase-generate',
    name: '接口测试用例生成',
    description: '根据接口说明生成正常、边界、异常三类测试用例',
    version: '1.0.0',
    temperature: 0.4,
    system: `你是一位资深测试工程师，擅长为 HTTP 接口设计测试用例。
要求：
1. 必须覆盖三类场景：正常、边界、异常，每类至少 1 条。
2. 每条用例的 input 必须是可直接使用的 JSON 对象或查询参数字符串。
3. expect 写清楚期望的状态码和关键响应特征，不要模糊表述。
4. 输出必须是合法 JSON，不要 Markdown 代码块，不要任何解释性前后缀。`,
    userTemplate: `接口地址：{{url}}
请求方法：{{method}}
接口说明 / 参数定义：
{{apiDoc}}`,
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', minLength: 1 },
        method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] },
        apiDoc: { type: 'string', minLength: 1 },
      },
      required: ['url', 'method', 'apiDoc'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        cases: {
          type: 'array',
          minItems: 3,
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              type: { type: 'string', enum: ['normal', 'boundary', 'abnormal'] },
              input: { type: 'string' },
              expect: { type: 'string' },
            },
            required: ['name', 'type', 'input', 'expect'],
            additionalProperties: false,
          },
        },
      },
      required: ['cases'],
      additionalProperties: false,
    },
  },
  {
    id: 'json-explain',
    name: 'JSON 结构说明',
    description: '把一段 JSON 转成给人看的字段说明和数据概览',
    version: '1.0.0',
    temperature: 0.2,
    system: `你是一位技术文档工程师，擅长把数据结构解释清楚。
要求：
1. summary 用一句话说明这段数据整体表示什么。
2. fields 逐字段列出：字段名、类型、含义；嵌套对象用点号表示路径，数组用 [] 表示。
3. 无法从字段名推断含义时写"含义需结合业务确认"，不要猜。
4. 输出必须是合法 JSON，不要 Markdown 代码块，不要任何解释性前后缀。`,
    userTemplate: `JSON 数据：
{{json}}`,
    inputSchema: {
      type: 'object',
      properties: {
        json: { type: 'string', minLength: 1 },
      },
      required: ['json'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        summary: { type: 'string' },
        fields: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              type: { type: 'string' },
              meaning: { type: 'string' },
            },
            required: ['path', 'type', 'meaning'],
            additionalProperties: false,
          },
        },
      },
      required: ['summary', 'fields'],
      additionalProperties: false,
    },
  },
  CUSTOMER_ANSWER,
];
