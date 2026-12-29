import * as fs from 'fs/promises';
import * as path from 'path';
import { PlanStep } from './types';
import { z } from 'zod';
import { ToolRegistry } from '../toolRegistry';

export interface ProjectMemoryData {
    conventions: string[];
    recentRuns: Array<{ goal: string; summary: string; timestamp: string }>;
}

export class MemoryStore {
    private readonly filePath: string;

    constructor(workspaceRoot: string) {
        this.filePath = path.join(workspaceRoot, '.ollama-agent', 'memory.json');
    }

    async load(): Promise<ProjectMemoryData> {
        try {
            const raw = await fs.readFile(this.filePath, 'utf-8');
            const parsed = JSON.parse(raw) as Partial<ProjectMemoryData>;
            return {
                conventions: Array.isArray(parsed.conventions) ? parsed.conventions.filter((x): x is string => typeof x === 'string').slice(0, 50) : [],
                recentRuns: Array.isArray(parsed.recentRuns) ? parsed.recentRuns.filter((x) => x && typeof x.goal === 'string' && typeof x.summary === 'string' && typeof x.timestamp === 'string').slice(-10) : [],
            };
        } catch {
            return { conventions: [], recentRuns: [] };
        }
    }

    async formatForPrompt(): Promise<string> {
        const data = await this.load();
        const parts: string[] = [];
        if (data.conventions.length > 0) {
            parts.push(`Project conventions:\n${data.conventions.map((c) => `- ${c}`).join('\n')}`);
        }
        if (data.recentRuns.length > 0) {
            const latest = data.recentRuns.slice(-3);
            parts.push(
                `Recent completed tasks:\n${latest.map((r) => `- ${r.goal}: ${r.summary}`).join('\n')}`
            );
        }
        return parts.join('\n\n');
    }


    async addConvention(convention: string): Promise<string> {
        const normalized = convention.trim().replace(/\s+/g, ' ');
        if (!normalized) throw new Error('Convention cannot be empty.');
        const data = await this.load();
        const existing = data.conventions.find(x => x.toLowerCase() === normalized.toLowerCase());
        if (existing) return 'That project convention is already saved.';
        data.conventions.push(normalized.slice(0, 300));
        data.conventions = data.conventions.slice(-50);
        await fs.mkdir(path.dirname(this.filePath), { recursive: true });
        await fs.writeFile(this.filePath, JSON.stringify(data, null, 2), 'utf-8');
        return 'Saved project convention to .ollama-agent/memory.json';
    }

    async recordCompletion(goal: string, steps: PlanStep[]): Promise<void> {
        const data = await this.load();
        const summary = steps
            .map((s) => `${s.title} (${s.role})`)
            .join(' -> ')
            .slice(0, 300);

        data.recentRuns.push({
            goal: goal.slice(0, 160),
            summary,
            timestamp: new Date().toISOString(),
        });
        data.recentRuns = data.recentRuns.slice(-10);

        await fs.mkdir(path.dirname(this.filePath), { recursive: true });
        await fs.writeFile(this.filePath, JSON.stringify(data, null, 2), 'utf-8');
    }
}

export function registerProjectKnowledgeTool(registry: ToolRegistry): void {
    registry.register({
        name: 'save_project_convention',
        description: 'Persist a confirmed project coding convention so future agent sessions can follow it.',
        schema: z.object({ convention: z.string().min(1).max(300) }),
        jsonSchema: { type: 'object', properties: { convention: { type: 'string', maxLength: 300 } }, required: ['convention'] },
        execute: async ({ convention }, root) => new MemoryStore(root).addConvention(convention),
    });
}
