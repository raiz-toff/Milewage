import { coreTools } from './core-tools';
import type { ToolSpec } from './helpers';
import { earningsTools } from './tools/earnings';
import { expenseTools } from './tools/expenses';
import { shiftTools } from './tools/shifts';
import { taxAndOpsTools } from './tools/tax-and-ops';
import { vehicleTools } from './tools/vehicles';

const [getContext, getSummary, inspectApi, callApi] = coreTools as [
  ToolSpec,
  ToolSpec,
  ToolSpec,
  ToolSpec,
];

/**
 * Complete, stable-ordered 29-tool catalog for the MileWage MCP server:
 * 1-2: Orientation & summary (`get_context`, `get_summary`)
 * 3-6: Shifts, trips & stops (`read_shifts`, `manage_shift`, `manage_trips_and_stops`, `delete_shift_or_trip`)
 * 7-10: Earnings & platforms (`read_earnings_and_platforms`, `manage_earnings`, `manage_platform`, `delete_earnings_or_platform`)
 * 11-15: Expenses & receipts (`read_expenses`, `manage_expense`, `read_receipt`, `attach_receipt`, `delete_expense_or_receipt`)
 * 16-20: Vehicles, odometer & rates (`read_vehicles_and_rates`, `manage_vehicle`, `manage_odometer`, `manage_own_mileage_rate`, `delete_odometer_or_rate`)
 * 21-27: Tax, exports, settings, system & devices (`read_tax`, `manage_tax`, `delete_tax_item`, `export_report`, `update_settings`, `inspect_system`, `manage_system_and_devices`)
 * 28-29: OpenAPI escape hatch (`inspect_api`, `call_api`)
 */
export const allMcpTools: readonly ToolSpec[] = [
  getContext,
  getSummary,
  ...shiftTools,
  ...earningsTools,
  ...expenseTools,
  ...vehicleTools,
  ...taxAndOpsTools,
  inspectApi,
  callApi,
];
