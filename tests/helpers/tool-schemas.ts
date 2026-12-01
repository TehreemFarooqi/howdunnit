import { z } from 'zod';
import type { AgentTool } from '../../src/main/services/llm/ai-sdk';

export interface ToolSchema {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** What a model is shown of a tool: its name, description and input schema as JSON Schema (the way an MCP tool list gives it). */
export function toolSchemas(tools: Record<string, AgentTool>): ToolSchema[] {
  return Object.entries(tools).map(([name, def]) => {
    const schema = z.toJSONSchema(def.inputSchema as z.ZodType, { io: 'input' }) as Record<string, unknown>;
    if (schema.type !== 'object') throw new Error(`Tool ${name}: its input schema must be an object`);
    delete schema.$schema;
    return { name, description: def.description, inputSchema: schema };
  });
}
