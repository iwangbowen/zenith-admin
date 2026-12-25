import { commandContract } from '@zenith/shared/platform';
import { mock } from '@/mocks/utils/contract';
import { notFound } from '@/mocks/utils/handlers';
import { getMockCommandStatus } from '@/mocks/utils/command';

export const commandHandlers = [
  mock(commandContract.detail, ({ params, ok }) => {
    const status = getMockCommandStatus(params.id);
    return status ? ok(status) : notFound('命令不存在', { status: 404 });
  }),
];
