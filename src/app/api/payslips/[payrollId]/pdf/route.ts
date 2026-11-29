import { NextResponse } from "next/server";
import { getDashboardAccess } from "@/lib/dashboard-access";
import {
  getActiveSsoConfig,
  getEmployeeById,
  getEmployeeByLineId,
  getOrganizationById,
  getPayrollById,
} from "@/lib/data";
import { getLiffUserIdFromCookie } from "@/lib/liff-session";
import {
  buildPayslipPdf,
  payslipFilename,
} from "@/lib/payroll/payslip-pdf";
import {
  payrollPeriodDate,
  resolvePayrollPresentation,
} from "@/lib/payroll/presentation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function canReadPayslip(employeeId: string, orgId: string): Promise<boolean> {
  const lineUserId = await getLiffUserIdFromCookie();
  if (lineUserId) {
    const employee = await getEmployeeByLineId(lineUserId);
    if (employee?.id === employeeId && employee.account_status === "active") return true;
  }

  const access = await getDashboardAccess();
  return Boolean(access?.canViewPayroll && access.scope === "organization" && access.orgId === orgId);
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ payrollId: string }> },
) {
  const { payrollId } = await params;
  const payroll = await getPayrollById(payrollId);
  if (!payroll) {
    return NextResponse.json({ error: "Payslip not found." }, { status: 404 });
  }

  const employee = await getEmployeeById(payroll.employee_id);
  if (!employee) {
    return NextResponse.json({ error: "Employee not found." }, { status: 404 });
  }
  if (!(await canReadPayslip(employee.id, employee.org_id))) {
    return NextResponse.json(
      { error: "You are not authorized to read this payslip." },
      { status: 403 },
    );
  }

  const [organization, ssoConfig] = await Promise.all([
    getOrganizationById(employee.org_id),
    getActiveSsoConfig("TH", payrollPeriodDate(payroll.month_year)),
  ]);
  if (!organization) {
    return NextResponse.json({ error: "Organization not found." }, { status: 404 });
  }

  const presentation = resolvePayrollPresentation({
    payroll,
    employee,
    ssoConfig,
  });
  const pdf = await buildPayslipPdf({
    employee,
    organization,
    payroll: presentation,
  });
  const filename = payslipFilename(employee, payroll.month_year);
  const shouldDownload = new URL(request.url).searchParams.get("download") === "1";
  const body = pdf.buffer.slice(
    pdf.byteOffset,
    pdf.byteOffset + pdf.byteLength,
  ) as ArrayBuffer;

  return new Response(body, {
    headers: {
      "Cache-Control": "private, no-store, max-age=0",
      "Content-Disposition": `${shouldDownload ? "attachment" : "inline"}; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      "Content-Length": String(pdf.byteLength),
      "Content-Type": "application/pdf",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow, noarchive",
    },
  });
}
