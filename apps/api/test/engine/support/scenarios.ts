import { readdirSync } from 'node:fs';
import * as v from 'valibot';
import { Fact, FoldScenario } from '@tsundoku/contracts';

const dir = new URL('../scenarios/', import.meta.url);

export const scenarioFiles: string[] = readdirSync(dir)
	.filter((file) => file.endsWith('.json'))
	.sort();

export async function loadScenario(file: string): Promise<FoldScenario> {
	return v.parse(FoldScenario, await Bun.file(new URL(file, dir)).json());
}

const GOAL_ID = '00000000-0000-4000-8000-00000000f001';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export function expandFacts(scenario: FoldScenario): Fact[] {
	return scenario.facts.map((fact, index) =>
		v.parse(Fact, {
			id: uuid(index + 1),
			goalId: GOAL_ID,
			seq: fact.seq ?? String(index + 1),
			type: fact.type,
			v: 1,
			occurredAt: fact.occurredAt,
			receivedAt: fact.occurredAt,
			data: fact.data,
		}),
	);
}
