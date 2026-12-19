/**
 * SSH 客户端惰性加载入口：`ssh2` / `ssh2-sftp-client` 模块图只在首次建立远端连接时使用。
 * 使用动态 import（而非 require）保持测试中 vi.mock 对模块替换的可见性。
 */

type SshModule = typeof import('ssh2');
export type SshClientCtor = SshModule['Client'];

let sshModule: Promise<SshModule> | null = null;

export async function loadSshClient(): Promise<SshClientCtor> {
  sshModule ??= import('ssh2');
  return (await sshModule).Client;
}

type SftpClientCtor = (typeof import('ssh2-sftp-client'))['default'];
let sftpClientCtor: Promise<SftpClientCtor> | null = null;

export async function loadSftpClient(): Promise<SftpClientCtor> {
  sftpClientCtor ??= import('ssh2-sftp-client').then((mod) => mod.default);
  return sftpClientCtor;
}
