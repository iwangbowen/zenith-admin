import { COMMAND_ERROR_REASONS } from '@zenith/shared/core';

export type CommandErrorReason = (typeof COMMAND_ERROR_REASONS)[keyof typeof COMMAND_ERROR_REASONS];
export { COMMAND_ERROR_REASONS };
