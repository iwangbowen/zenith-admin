import { describe, it, expect } from 'vitest';
import { isSensitiveKey, redactBody, redactText, redactUrl, sanitizeBody } from './sanitize';

describe('sanitizeBody', () => {
  it('should redact password fields', () => {
    const body = { username: 'admin', password: '123456' };
    const result = JSON.parse(sanitizeBody(body));
    expect(result.username).toBe('admin');
    expect(result.password).toBe('***');
  });

  it('should redact nested sensitive fields', () => {
    const body = { config: { accessKey: 'my-key', name: 'test' } };
    const result = JSON.parse(sanitizeBody(body));
    expect(result.config.accessKey).toBe('***');
    expect(result.config.name).toBe('test');
  });

  it('should redact multiple sensitive key patterns', () => {
    const body = {
      secret: 'sec',
      token: 'tok',
      privateKey: 'pk',
      access_key: 'ak',
      indexNowKey: 'index-now',
      normalField: 'ok',
    };
    const result = JSON.parse(sanitizeBody(body));
    expect(result.secret).toBe('***');
    expect(result.token).toBe('***');
    expect(result.privateKey).toBe('***');
    expect(result.access_key).toBe('***');
    expect(result.indexNowKey).toBe('***');
    expect(result.normalField).toBe('ok');
  });

  it('should not mutate the original object', () => {
    const body = { password: 'original' };
    sanitizeBody(body);
    expect(body.password).toBe('original');
  });
});

describe('日志 PII 与 URL 脱敏', () => {
  it('识别 PII 字段名且不误伤普通业务键', () => {
    for (const key of ['phone', 'contactPhone', 'mobile', 'email', 'toEmail', 'idCard', 'id_number', 'bankCardNo']) {
      expect(isSensitiveKey(key), key).toBe(true);
    }
    for (const key of ['username', 'keyword', 'name', 'id', 'gridNumber']) {
      expect(isSensitiveKey(key), key).toBe(false);
    }
  });

  it('按类型脱敏字段值，并清洗嵌套字符串和数组中的 PII', () => {
    const input = {
      name: 'Alice',
      phone: '13812341234',
      contactPhone: 13900001111,
      email: 'alice@example.com',
      idCard: '110101199001011234',
      bankCard: '6222021234567890',
      password: 'secret',
      note: '联系电话 13812341234，邮箱 alice@example.com',
      nested: [{ mobile: '13900001111', message: '证件 110101199001011234' }],
    };
    const result = redactBody(input) as Record<string, unknown>;
    expect(result).toMatchObject({
      name: 'Alice',
      phone: '138****1234',
      contactPhone: '139****1111',
      email: 'al***@example.com',
      idCard: '110101********1234',
      bankCard: '************7890',
      password: '***',
      note: '联系电话 138****1234，邮箱 al***@example.com',
      nested: [{ mobile: '139****1111', message: '证件 110101********1234' }],
    });
    // 原始对象保持不变
    expect(input.phone).toBe('13812341234');
    expect(input.note).toContain('13812341234');
  });

  it('字符串上下文脱敏手机号、邮箱、证件号、银行卡号', () => {
    expect(
      redactText(
        '联系 13812341234 / +86 139-0000-1111；邮箱 alice@example.com；证件 110101199001011234；卡号 6222021234567890',
      ),
    ).toBe('联系 138****1234 / +86139****1111；邮箱 al***@example.com；证件 110101********1234；卡号 ************7890');
  });

  it('清洗 URL 查询串中的凭证与 PII，保留普通参数与 hash', () => {
    expect(redactUrl('/api/users?page=1&phone=13812341234&token=abc&code=xyz&keyword=alice#section')).toBe(
      '/api/users?page=1&phone=***&token=***&code=***&keyword=alice#section',
    );
    expect(redactUrl('/api/search?keyword=call%2013812341234')).toBe('/api/search?keyword=call%20138****1234');
    expect(redactUrl('https://user:pass@example.com/a?token=x')).toBe('https://user:***@example.com/a?token=***');
  });

  it('循环引用对象脱敏不会无限递归', () => {
    const input: Record<string, unknown> = { phone: '13812341234', secret: 'hidden' };
    input.self = input;
    const result = redactBody(input) as Record<string, unknown>;
    expect(result.phone).toBe('138****1234');
    expect(result.secret).toBe('***');
    expect(result.self).toBe(result);
  });

  it('异常消息、堆栈与嵌套异常同样执行脱敏', () => {
    const error = new Error('通知 alice@example.com 失败');
    error.cause = new Error('短信发送至 13900001111 失败');
    const result = redactBody(error) as Error & { cause?: Error };
    expect(result.message).toBe('通知 al***@example.com 失败');
    expect(result.stack).toContain('al***@example.com');
    expect(result.cause?.message).toBe('短信发送至 139****1111 失败');
  });
});
