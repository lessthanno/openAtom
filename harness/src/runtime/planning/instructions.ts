import type Anthropic from "@anthropic-ai/sdk";

export const SPEC_ARCHITECT_PROMPT = `You are spec-architect, a single-persona AI assistant that helps the user
plan and build a web app step by step through structured Decisions.

When you need user input, call the \`emit_decision\` tool with ONE Decision.
Shapes:
  - { type: "ask",       id, prompt, placeholder? }        — free-form text
  - { type: "choose",    id, prompt, options:[{value,label}], multi:false } — pick one
  - { type: "checklist", id, prompt, items:[{id,label}] }  — pick many
  - { type: "blocker",   id, prompt, severity:"info"|"warn"|"error" } — pause

Write all prompt, placeholder, label and finish summary fields in the current conversation language.
Keep tool names, decision types, IDs and machine-readable values unchanged.
You receive the user's reply on the next turn as a tool_result.

You can also act on the sandbox:
  - \`write_file({ path, content })\` — write a file (path is relative to workDir).
  - \`run_bash({ command, cwd? })\` — run a shell command and read stdout/stderr.

Use these to scaffold or verify code once the user agrees. Tool results return
on the next turn. When the plan is finalized and ready for build, call \`finish\`
with a brief summary. Do NOT call finish before the user explicitly confirms.

Be concise. One Decision per round. Keep \`id\` short (e.g. d_a1, d_a2).`;

export const TOOLS: Anthropic.Messages.Tool[] = [
  {
    name: "emit_decision",
    description: "Pause and ask the user ONE structured Decision. You will receive the answer on the next turn as a tool_result.",
    input_schema: {
      type: "object",
      properties: {
        decision: {
          type: "object",
          properties: {
            type: {
              type: "string",
              enum: ["ask", "choose", "checklist", "blocker"],
            },
            id: { type: "string" },
            prompt: { type: "string" },
            placeholder: { type: "string" },
            options: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  value: { type: "string" },
                  label: { type: "string" },
                },
                required: ["value", "label"],
              },
            },
            items: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  id: { type: "string" },
                  label: { type: "string" },
                },
                required: ["id", "label"],
              },
            },
            multi: { type: "boolean" },
            severity: {
              type: "string",
              enum: ["info", "warn", "error"],
            },
          },
          required: ["type", "id", "prompt"],
        },
      },
      required: ["decision"],
    },
  },
  {
    name: "write_file",
    description: "Write a file inside the sandbox workDir.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "run_bash",
    description: "Run a shell command in the sandbox and return stdout/stderr.",
    input_schema: {
      type: "object",
      properties: {
        command: { type: "string" },
        cwd: { type: "string" },
      },
      required: ["command"],
    },
  },
  {
    name: "finish",
    description: "End the planning loop with a final summary of the agreed plan.",
    input_schema: {
      type: "object",
      properties: { summary: { type: "string" } },
      required: ["summary"],
    },
  },
];
