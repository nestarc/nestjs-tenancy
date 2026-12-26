export function readTopLevelBlock(workflow: string, key: string): string {
  const lines = workflow.split('\n');
  const start = lines.findIndex((line) => line === `${key}:`);

  if (start === -1) {
    throw new Error(`Missing workflow block: ${key}`);
  }

  const nextBlock = lines.findIndex(
    (line, index) => index > start && /^[a-z][a-z-]*:$/.test(line),
  );

  return lines.slice(start, nextBlock === -1 ? undefined : nextBlock).join('\n');
}

export function readJobBlock(workflow: string, jobId: string): string {
  const lines = workflow.split('\n');
  const start = lines.findIndex((line) => line === `  ${jobId}:`);

  if (start === -1) {
    throw new Error(`Missing workflow job: ${jobId}`);
  }

  const nextJob = lines.findIndex(
    (line, index) => index > start && /^ {2}[a-z0-9-]+:$/.test(line),
  );

  return lines.slice(start, nextJob === -1 ? undefined : nextJob).join('\n');
}

export function readJobIds(workflow: string): string[] {
  return readTopLevelBlock(workflow, 'jobs')
    .split('\n')
    .flatMap((line) => line.match(/^ {2}([a-z0-9-]+):$/)?.[1] ?? []);
}

export function readNeeds(block: string): string[] {
  const inline = block.match(/^ {4}needs\s*:\s*\[([^\]]*)\]$/m);
  if (inline) {
    return inline[1]
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
  }

  const scalar = block.match(/^ {4}needs\s*:\s*([a-z0-9-]+)$/m);
  if (scalar) return [scalar[1]];
  if (/^ {4}needs\s*:/m.test(block)) {
    throw new Error('Unsupported needs declaration');
  }
  return [];
}

export function readTimeout(block: string): number | null {
  const match = block.match(/^ {4}timeout-minutes: (\d+)$/m);
  return match ? Number(match[1]) : null;
}

interface WorkflowStep {
  block: string;
  continueOnError: string | null;
  if: string | null;
  run: string | null;
  uses: string | null;
}

export function readSteps(block: string): WorkflowStep[] {
  const lines = block.split('\n');
  const stepsStart = lines.findIndex((line) => /^ {4}steps\s*:$/.test(line));
  if (stepsStart === -1) return [];

  const stepBlocks: string[][] = [];
  for (const line of lines.slice(stepsStart + 1)) {
    if (/^ {6}-\s+/.test(line)) stepBlocks.push([line]);
    else if (stepBlocks.length > 0) stepBlocks.at(-1)?.push(line);
  }

  return stepBlocks.map((stepLines) => {
    const readScalar = (key: string): string | null => {
      const pattern = new RegExp(
        `^(?: {6}-\\s+| {8})${key}\\s*:\\s*(.+)$`,
      );
      return stepLines.map((line) => line.match(pattern)?.[1]).find(Boolean) ?? null;
    };

    return {
      block: stepLines.join('\n'),
      continueOnError: readScalar('continue-on-error'),
      if: readScalar('if'),
      run: readScalar('run'),
      uses: readScalar('uses'),
    };
  });
}

export function readRunCommands(block: string): string[] {
  return readSteps(block).flatMap((step) => step.run ?? []);
}

export function readJobMap(block: string, key: string): Record<string, string> {
  const lines = block.split('\n');
  const start = lines.findIndex((line) => line === `    ${key}:`);
  if (start === -1) throw new Error(`Missing job map: ${key}`);

  return Object.fromEntries(
    lines.slice(start + 1).flatMap((line) => {
      const entry = line.match(/^ {6}([a-z-]+)\s*:\s*(.+)$/);
      return entry ? [[entry[1], entry[2]]] : [];
    }),
  );
}

export function expectRequiredJob(block: string): void {
  expect(block).not.toMatch(/^ {4}if\s*:/m);
  expect(block).not.toMatch(/^ {4}continue-on-error\s*:/m);
}
