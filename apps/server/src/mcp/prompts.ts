import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';

/** Built-in MCP workflow prompts for common gig-driver reviews and data entry. */
export function registerMcpPrompts(server: McpServer) {
  server.registerPrompt(
    'weekly-review',
    {
      title: 'Weekly shift and earnings review',
      description:
        'Summarizes shifts, deadhead ratio, platform hourly pay, flagged shifts, and due recurring expenses for a period.',
      argsSchema: z.object({
        from: z
          .string()
          .optional()
          .describe('Optional start date YYYY-MM-DD (defaults to start of current week).'),
        to: z.string().optional().describe('Optional end date YYYY-MM-DD (defaults to today).'),
      }),
    },
    async ({ from, to }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              'Run a complete MileWage period review:',
              '1. Call `get_context` first to learn my currency, distance unit, time zone, today’s date, active platforms, and any due recurring expenses.',
              `2. Call \`get_summary\` (${from ? `from=${from}` : 'current week start'}${to ? `, to=${to}` : ', to=today'}, series_by="day") and \`read_shifts\` (action="list") for the same range.`,
              '3. Highlight total earnings, effective hourly pay, business vs deadhead split, mileage deduction, any shifts with review flags or missing earnings, and any due recurring expenses.',
            ].join('\n'),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    'tax-checkup',
    {
      title: 'Tax-year readiness and logbook audit',
      description:
        'Checks year-start/end odometer readings, unreviewed shifts, deductible expenses missing receipts, and tax jar status.',
      argsSchema: z.object({
        year: z.string().optional().describe('Four-digit tax year (defaults to current year).'),
      }),
    },
    async ({ year }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              `Audit my MileWage tax readiness${year ? ` for ${year}` : ' for the current tax year'}:`,
              '1. Call `get_context` to check my country, region, currency, distance unit, and active modules.',
              '2. Check `read_vehicles_and_rates` for year_start and year_end odometer readings across active vehicles.',
              '3. Check `read_shifts` for unfinalized or flagged shifts in the year.',
              '4. Check `read_expenses` (totals and list) for deductible expenses missing receipts.',
              '5. If the tax module is active, call `read_tax` to review the estimate, deadlines, vehicle deduction method, and tax jar balance, then give me a clear checklist of anything left to fix.',
            ].join('\n'),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    'log-work',
    {
      title: 'Log shifts, earnings, or expenses',
      description:
        'Guided assistant workflow for entering missed shifts, platform earnings, odometer readings, or expenses with receipts.',
      argsSchema: z.object({
        notes: z
          .string()
          .describe('What you want to log (e.g. shift times, payouts, or expense details).'),
      }),
    },
    async ({ notes }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              'Log the following into MileWage:',
              notes,
              '',
              'First call `get_context` to resolve my timezone, today’s date, vehicles, platforms, and expense categories. Confirm any ambiguous values before writing, and report every created/updated record ID when done.',
            ].join('\n'),
          },
        },
      ],
    }),
  );
}
