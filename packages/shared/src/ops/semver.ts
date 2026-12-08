function parseSemver(v: string) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([\w.-]+))?/.exec(v);
  if (!m) return null;
  return { nums: [BigInt(m[1]), BigInt(m[2]), BigInt(m[3])], pre: m[4] ?? null };
}

/** a>b 返回正数，a<b 返回负数，相等返回 0；非法输入退化为字符串比较 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return a.localeCompare(b);
  for (let i = 0; i < 3; i++) {
    if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] < pb.nums[i] ? -1 : 1;
  }
  if (pa.pre === pb.pre) return 0;
  if (pa.pre === null) return 1; // 正式版 > 预发布版
  if (pb.pre === null) return -1;
  const left = pa.pre.split('.');
  const right = pb.pre.split('.');
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const aPart = left[index];
    const bPart = right[index];
    if (aPart === bPart) continue;
    const aNumeric = /^\d+$/.test(aPart);
    const bNumeric = /^\d+$/.test(bPart);
    if (aNumeric && bNumeric) {
      const aNumber = BigInt(aPart);
      const bNumber = BigInt(bPart);
      if (aNumber !== bNumber) return aNumber < bNumber ? -1 : 1;
    } else if (aNumeric !== bNumeric) {
      return aNumeric ? -1 : 1;
    } else {
      return aPart < bPart ? -1 : 1;
    }
  }
  return left.length - right.length;
}
