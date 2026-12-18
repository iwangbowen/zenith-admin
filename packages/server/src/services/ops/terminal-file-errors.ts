import { HTTPException } from 'hono/http-exception';

export function isErrno(err: unknown, ...codes: string[]): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === 'string' && codes.includes(code);
}

export function rethrowFileReadError(err: unknown): never {
  if (isErrno(err, 'ENOENT', 'ENOTDIR')) {
    throw new HTTPException(404, { message: '文件不存在或已移动' });
  }
  if (isErrno(err, 'EACCES', 'EPERM')) {
    throw new HTTPException(403, { message: '服务器没有权限读取此文件，文件可能受系统保护。' });
  }
  if (isErrno(err, 'EBUSY')) {
    throw new HTTPException(409, { message: '文件正在被系统或其他程序占用，请稍后重试。' });
  }
  if (isErrno(err, 'EISDIR')) {
    throw new HTTPException(400, { message: '不能读取目录内容' });
  }
  throw err;
}
