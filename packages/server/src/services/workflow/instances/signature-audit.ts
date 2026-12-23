/** 签名图片只进入业务快照；审计保留签署元信息，不复制 PNG 内容。 */
export function redactWorkflowSignatureImages<T>(value: T): T {
  if (typeof value === 'string' && value.startsWith('data:image/png;base64,')) return '[签名图片已隐藏]' as T;
  if (Array.isArray(value)) {
    const redacted = value.map(redactWorkflowSignatureImages);
    return redacted.some((item, index) => item !== value[index]) ? (redacted as T) : value;
  }
  if (value && typeof value === 'object') {
    let copy: Record<string, unknown> | undefined;
    for (const [key, item] of Object.entries(value)) {
      const redacted = redactWorkflowSignatureImages(item);
      if (redacted !== item) {
        copy ??= { ...(value as Record<string, unknown>) };
        Object.defineProperty(copy, key, { value: redacted, writable: true, configurable: true, enumerable: true });
      }
    }
    return (copy ?? value) as T;
  }
  return value;
}
