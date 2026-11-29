import "server-only";

import { getWorkforceAnalytics, type WorkforceAnalytics, type WorkforceAnalyticsOptions } from "@/lib/analytics";
import type { AnalyticsAccess } from "@/lib/analytics-access";
import { buildDemoWorkforceAnalytics, shouldUseDemoWorkforceSource } from "@/lib/demo-workforce";

export async function loadAuthorizedWorkforceAnalytics(
  access: Pick<AnalyticsAccess, "orgId" | "scope" | "employeeIds" | "canViewPayroll">,
  options: Pick<WorkforceAnalyticsOptions, "days" | "startDate" | "endDate"> = {},
): Promise<WorkforceAnalytics> {
  const analytics = access.scope === "organization" && shouldUseDemoWorkforceSource(access.orgId)
    ? buildDemoWorkforceAnalytics(options.days ?? 30, { orgId: access.orgId, scope: access.scope, startDate: options.startDate, endDate: options.endDate })
    : await getWorkforceAnalytics({ ...options, orgId: access.orgId, scope: access.scope,
        employeeIds: access.scope === "team" ? access.employeeIds ?? [] : undefined });
  if (access.canViewPayroll) return analytics;
  // Clear financial evidence before analytics reaches any client, export or AI caller.
  return {
    ...analytics,
    summary: { ...analytics.summary, latestPayrollMonth: null, latestGrossPayroll: 0,
      latestNetPayroll: 0, employerSsoCost: 0, salaryCoverageRate: 0 },
    departments: analytics.departments.map((row) => ({ ...row, latestGrossPay: 0, latestNetPay: 0 })),
    payrollTrend: [], dataQuality: analytics.dataQuality.filter((issue) => issue.key !== "missing_salary"),
    raw: { ...analytics.raw, payrolls: [], performanceReviews: [], employees: analytics.raw.employees.map((employee) => ({
      ...employee, base_salary: null, bank_account: null, sso_number: null, national_id: null,
      tax_profile: { personal_allowance: 0, spouse_allowance: 0, child_allowance: 0, parent_allowance: 0,
        insurance_deduction: 0, provident_fund_deduction: 0, other_deductions: 0 },
    })) },
  };
}
