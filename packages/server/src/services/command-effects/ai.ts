import { runEvalExperiment } from '../ai/ai-eval.service';
import { addKbDocument, deleteKbDocument, importKbUrl } from '../ai/ai-knowledge.service';
import { inputBody, inputParams, registerPayloadEffect } from './payload';

export function registerAiCommandEffects(): void {
  registerPayloadEffect('ai.eval.id.experiments.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: string };
    return runEvalExperiment(id, inputBody(input) as Parameters<typeof runEvalExperiment>[1]);
  });
  registerPayloadEffect('ai.knowledge.bases.id.documents.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return addKbDocument(id, inputBody(input) as Parameters<typeof addKbDocument>[1]);
  });
  registerPayloadEffect('ai.knowledge.bases.id.documents.import.url.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return importKbUrl(id, inputBody(input) as Parameters<typeof importKbUrl>[1]);
  });
  registerPayloadEffect('ai.knowledge.bases.id.documents.docId.delete', async ({ input }) => {
    const { id, docId } = inputParams(input) as { id: number; docId: number };
    await deleteKbDocument(id, docId);
    return null;
  });
}
