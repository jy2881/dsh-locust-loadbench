/**
 * LoadBench 校验层:接口卡 schema 校验(状态机的 validated 闸门)。
 * 返回 { ok:true, card } 或 { ok:false, missing:[...] , message }。
 */

const PROTOCOLS = ['http', 'ws', 'async-http'];
const PARAM_SOURCES = ['data', 'random', 'upstream', 'const'];
const DATA_STRATEGIES = ['sequential', 'random', 'partitioned'];

/**
 * 校验接口卡。card 字段(见实现设计 §7,JSON 版):
 * id, protocol, method(http/async-http 必填), path, auth?, params?, metrics?, monitor?
 */
export function validateApiCard(card) {
  const missing = [];
  const c = card && typeof card === 'object' ? { ...card } : {};

  if (!c.id || typeof c.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(c.id)) {
    missing.push('id:小写字母/数字/连字符,如 "order"');
  }
  if (!PROTOCOLS.includes(c.protocol)) {
    missing.push(`protocol:必须是 ${PROTOCOLS.join(' | ')}`);
  }
  if ((c.protocol === 'http' || c.protocol === 'async-http') && !c.method) {
    missing.push('method:http/async-http 必填,如 POST');
  }
  if (!c.path || typeof c.path !== 'string') {
    missing.push('path:请求路径或 WS 地址,如 /v1/order');
  }

  // params:每个参数必须声明来源
  if (c.params !== undefined) {
    if (typeof c.params !== 'object' || Array.isArray(c.params)) {
      missing.push('params:必须是对象,键为参数名');
    } else {
      for (const [k, v] of Object.entries(c.params)) {
        if (!v || !PARAM_SOURCES.includes(v.source)) {
          missing.push(`params.${k}.source:必须是 ${PARAM_SOURCES.join(' | ')}`);
          continue;
        }
        if (v.source === 'data') {
          if (!v.file) missing.push(`params.${k}.file:source=data 时必填(工程 data/ 下的文件名)`);
          if (!v.column) missing.push(`params.${k}.column:source=data 时必填(取哪一列)`);
          if (v.strategy !== undefined && !DATA_STRATEGIES.includes(v.strategy)) {
            missing.push(`params.${k}.strategy:必须是 ${DATA_STRATEGIES.join(' | ')}`);
          }
        }
        if (v.source === 'upstream' && !v.from) {
          missing.push(`params.${k}.from:source=upstream 时必填,如 "api:login.token"`);
        }
        if (v.source === 'const' && v.value === undefined) {
          missing.push(`params.${k}.value:source=const 时必填`);
        }
      }
    }
  }

  // metrics:缺省时按协议给默认
  if (c.metrics === undefined && c.protocol) {
    c.metrics =
      c.protocol === 'ws'
        ? [{ type: 'WS', name: c.id || 'events' }]
        : [{ type: 'HTTP', name: c.id || 'request' }];
  } else if (c.metrics !== undefined) {
    if (!Array.isArray(c.metrics) || c.metrics.some((m) => !m || !m.type || !m.name)) {
      missing.push('metrics:必须是 [{type, name}] 数组');
    }
  }

  if (c.auth !== undefined && (typeof c.auth !== 'object' || !c.auth.type)) {
    missing.push('auth:必须是 { type, ... } 对象,如 {type:"bearer", from:"api:login.token"}');
  }

  if (missing.length > 0) {
    return {
      ok: false,
      code: 'SCHEMA_INVALID',
      missing,
      message: `接口卡缺少/不合法 ${missing.length} 项,请逐项与用户确认后重新提交`,
    };
  }
  c.method = c.method ? String(c.method).toUpperCase() : undefined;
  return { ok: true, card: c };
}

/** 校验环境条目。 */
export function validateEnv(env) {
  const missing = [];
  if (!env || typeof env !== 'object') missing.push('env 对象');
  else {
    if (!env.name || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(env.name)) missing.push('name:小写字母/数字/连字符,如 staging');
    if (!env.base_url || !/^https?:\/\//.test(env.base_url)) missing.push('base_url:以 http(s):// 开头');
  }
  return missing.length
    ? { ok: false, code: 'SCHEMA_INVALID', missing, message: '环境信息不完整' }
    : { ok: true };
}
