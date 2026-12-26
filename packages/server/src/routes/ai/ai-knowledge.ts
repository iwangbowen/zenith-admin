import { OpenAPIHono } from '@hono/zod-openapi';
import { aiKnowledgeBaseContract } from '@zenith/shared/ai';
import { defineContractRoute, defineAutoDurableContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const {
  listKnowledgeBases,
  createKnowledgeBase,
  updateKnowledgeBase,
  deleteKnowledgeBase,
  listKbDocuments,
  listKbChunks,
} = lazyService(() => import('../../services/ai/ai-knowledge.service'));

const router = new OpenAPIHono({ defaultHook: validationHook });

/** 聊天页挂载选择器用：无需 kb:list 权限，仅登录即可读取自己的知识库 */
const available = defineContractRoute(aiKnowledgeBaseContract.all, {
  handler: async (c) => c.json(okBody(await listKnowledgeBases()), 200),
});
const update = defineContractRoute(aiKnowledgeBaseContract.update, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    return c.json(okBody(await updateKnowledgeBase(id, c.req.valid('json')), '更新成功'), 200);
  },
});

const remove = defineContractRoute(aiKnowledgeBaseContract.remove, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    await deleteKnowledgeBase(id);
    return c.json(okBody(null, '删除成功'), 200);
  },
});

const listDocs = defineContractRoute(aiKnowledgeBaseContract.documents, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    return c.json(okBody(await listKbDocuments(id)), 200);
  },
});

const addDoc = defineAutoDurableContractRoute(aiKnowledgeBaseContract.addDocument, {});

const importUrl = defineAutoDurableContractRoute(aiKnowledgeBaseContract.importUrl, {});

const listChunks = defineContractRoute(aiKnowledgeBaseContract.chunks, {
  handler: async (c) => {
    const { id, docId } = c.req.valid('param');
    return c.json(okBody(await listKbChunks(id, docId)), 200);
  },
});

const removeDoc = defineAutoDurableContractRoute(aiKnowledgeBaseContract.removeDocument, {});

mountCrud(
  router,
  aiKnowledgeBaseContract,
  { create: createKnowledgeBase, list: listKnowledgeBases },
  { exclude: ['update', 'remove'] },
  [available, update, remove, listDocs, addDoc, importUrl, listChunks, removeDoc],
);

export default router;
