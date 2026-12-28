/**
 * Manual opt-in Free-Tier Gemini smoke test (SPEC-07 §9).
 * Excluded from automated CI runs (not matching *.test.ts).
 *
 * Usage (explicitly spend <= 2 RPD):
 *   GEMINI_API_KEY="AIza..." npx tsx src/core/ai/__tests__/manual/live-gemini-smoke.manual.ts
 */
import { GeminiRestClient } from '../../infrastructure/gemini/GeminiRestClient';
import { composeCurationPrompt } from '../../domain/prompting/PromptComposer';
import { validateAndCleanAiResponse } from '../../domain/prompting/AiResponseValidator';
import { buildWorkspacePathIndex } from '../../domain/grounding/WorkspacePathIndex';
import { groundAiFilterResponse } from '../../domain/grounding/PathGroundingEngine';
import { encodeWorkspaceToAiWire } from '../../domain/prompting/AiTreeEncoder';
import { createRivneGoldenTree } from '../fixtures/rivne-golden-tree';

async function main() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.log('Skipped: set GEMINI_API_KEY to run manual live Gemini smoke test.');
    return;
  }

  const client = new GeminiRestClient();
  const models = await client.listModels(apiKey);
  console.log(`Discovered ${models.length} Gemini models.`);

  const rivne = createRivneGoldenTree();
  const snapshotNodes = rivne.nodes
    .filter((n) => !n.isDirectory && !n.isIgnored)
    .map((n) => ({
      relativePath: n.relativePath,
      name: n.name,
      isDirectory: false,
      sizeBytes: n.sizeBytes,
      depth: n.depth,
    }));

  const wire = encodeWorkspaceToAiWire({
    rootName: 'Rivne',
    nodes: snapshotNodes,
    metaMode: 'off',
    csharpMetaByPath: new Map(),
    asmdefMetaByPath: new Map(),
    ubiquitousTypes: [],
  });

  const prompt = composeCurationPrompt({
    wireText: wire.wireText,
    metaMode: 'off',
    taskBrief: {
      rawText: 'Working on hydrology streaming, L2 solver, river carving, and water shaders.',
      strictness: 'balanced',
      targetExcludeDisposition: 'demote_to_meta_only',
    },
    schemaMode: 'responseJsonSchema',
  });

  const targetModel = models.find((m) => m.freeTierEligible)?.id ?? 'gemini-2.5-flash';
  const count = await client.countTokens(apiKey, targetModel, prompt.systemInstruction, prompt.userPrompt);
  console.log(`Exact countTokens for ${targetModel}: ${count.totalTokens}`);

  const response = await client.generateStructuredJson({
    apiKey,
    modelId: targetModel,
    systemInstruction: prompt.systemInstruction,
    userPrompt: prompt.userPrompt,
    schemaMode: 'responseJsonSchema',
    thinkingEffort: 'low',
    includeThoughtSummary: false,
  });

  const validated = validateAndCleanAiResponse(response.rawJsonText, {
    totalWorkspaceFiles: snapshotNodes.length,
    rootName: 'Rivne',
  });
  if (!validated.ok) {
    throw new Error(`Validation failed: ${validated.code} - ${validated.message}`);
  }

  const index = buildWorkspacePathIndex(rivne.nodes, 'Rivne');
  const report = groundAiFilterResponse(validated.response, index);
  console.log('Grounding summary:', report.summary);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
