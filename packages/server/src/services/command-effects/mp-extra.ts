import { publishMpConditionalMenu } from '../mp/mp-conditional-menu.service';
import { pushMpDraft } from '../mp/mp-draft.service';
import {
  blacklistMpFans,
  syncMpBlacklist,
  syncMpFans,
  unblacklistMpFans,
} from '../mp/mp-fan.service';
import { syncMpKfAccounts } from '../mp/mp-kf.service';
import {
  acceptMpKfSession,
  closeMpKfSession,
  replyMpKfSession,
  transferMpKfSession,
} from '../mp/mp-kf-session.service';
import { syncMpMaterials } from '../mp/mp-material.service';
import { deleteMpMenu, pullMpMenu, publishMpMenu } from '../mp/mp-menu.service';
import { sendCustomMessage } from '../mp/mp-message.service';
import { syncMpTags } from '../mp/mp-tag.service';
import {
  batchSendMpTemplate,
  sendMpTemplate,
  setMpTemplateIndustry,
  syncMpTemplates,
} from '../mp/mp-template.service';
import { inputBody, inputParams, registerPayloadEffect } from './payload';

export function registerMpExtraCommandEffects(): void {
  registerPayloadEffect('mp.conditional.menus.id.publish.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return publishMpConditionalMenu(id);
  });
  registerPayloadEffect('mp.drafts.id.push.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return pushMpDraft(id);
  });
  registerPayloadEffect('mp.fans.sync.post', async ({ input }) => {
    const { accountId } = inputBody(input) as { accountId: number };
    return syncMpFans(accountId);
  });
  registerPayloadEffect('mp.fans.blacklist.post', async ({ input }) => {
    const { accountId, openids } = inputBody(input) as { accountId: number; openids: string[] };
    return blacklistMpFans(accountId, openids);
  });
  registerPayloadEffect('mp.fans.unblacklist.post', async ({ input }) => {
    const { accountId, openids } = inputBody(input) as { accountId: number; openids: string[] };
    return unblacklistMpFans(accountId, openids);
  });
  registerPayloadEffect('mp.fans.sync.blacklist.post', async ({ input }) => {
    const { accountId } = inputBody(input) as { accountId: number };
    return syncMpBlacklist(accountId);
  });
  registerPayloadEffect('mp.kf.accounts.sync.post', async ({ input }) => {
    const { accountId } = inputBody(input) as { accountId: number };
    return syncMpKfAccounts(accountId);
  });
  registerPayloadEffect('mp.kf.sessions.id.accept.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return acceptMpKfSession(id, inputBody(input) as Parameters<typeof acceptMpKfSession>[1]);
  });
  registerPayloadEffect('mp.kf.sessions.id.transfer.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return transferMpKfSession(id, inputBody(input) as Parameters<typeof transferMpKfSession>[1]);
  });
  registerPayloadEffect('mp.kf.sessions.id.close.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return closeMpKfSession(id, inputBody(input) as Parameters<typeof closeMpKfSession>[1]);
  });
  registerPayloadEffect('mp.kf.sessions.id.reply.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return replyMpKfSession(id, inputBody(input) as Parameters<typeof replyMpKfSession>[1]);
  });
  registerPayloadEffect('mp.materials.sync.post', async ({ input }) => {
    const { accountId } = inputBody(input) as { accountId: number };
    return syncMpMaterials(accountId);
  });
  registerPayloadEffect('mp.menu.publish.post', async ({ input }) => {
    const { accountId } = inputBody(input) as { accountId: number };
    return publishMpMenu(accountId);
  });
  registerPayloadEffect('mp.menu.pull.post', async ({ input }) => {
    const { accountId } = inputBody(input) as { accountId: number };
    return pullMpMenu(accountId);
  });
  registerPayloadEffect('mp.menu.delete.post', async ({ input }) => {
    const { accountId } = inputBody(input) as { accountId: number };
    return deleteMpMenu(accountId);
  });
  registerPayloadEffect('mp.messages.send.post', async ({ input }) => {
    return sendCustomMessage(inputBody(input) as unknown as Parameters<typeof sendCustomMessage>[0]);
  });
  registerPayloadEffect('mp.tags.sync.post', async ({ input }) => {
    const { accountId } = inputBody(input) as { accountId: number };
    return syncMpTags(accountId);
  });
  registerPayloadEffect('mp.templates.industry.put', async ({ input }) => {
    const { accountId, industryId1, industryId2 } = inputBody(input) as {
      accountId: number;
      industryId1: string;
      industryId2: string;
    };
    return setMpTemplateIndustry(accountId, industryId1, industryId2);
  });
  registerPayloadEffect('mp.templates.batch.send.post', async ({ input }) => {
    return batchSendMpTemplate(inputBody(input) as unknown as Parameters<typeof batchSendMpTemplate>[0]);
  });
  registerPayloadEffect('mp.templates.sync.post', async ({ input }) => {
    const { accountId } = inputBody(input) as { accountId: number };
    return syncMpTemplates(accountId);
  });
  registerPayloadEffect('mp.templates.send.post', async ({ input }) => {
    return sendMpTemplate(inputBody(input) as unknown as Parameters<typeof sendMpTemplate>[0]);
  });
}
