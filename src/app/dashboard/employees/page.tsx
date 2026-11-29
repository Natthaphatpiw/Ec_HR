import { Download, Search } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { DashboardTopbar } from "@/components/dashboard/topbar";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { getEmployeeName } from "@/lib/data";
import { requireDashboardAccess } from "@/lib/dashboard-access";
import { getDashboardEmployees } from "@/lib/dashboard-monitoring";
import { formatCurrency } from "@/lib/utils";

const ROLE_VARIANT: Record<string, "default" | "muted"> = {
  employee: "muted",
  supervisor: "default",
  hr: "default",
  executive: "default",
};

export default async function EmployeesPage({ searchParams }: { searchParams: Promise<{ q?: string | string[] }> }) {
  const access = await requireDashboardAccess();
  const [t, scopedEmployees, params] = await Promise.all([
    getTranslations("dashboard.employees"),
    getDashboardEmployees(access),
    searchParams,
  ]);
  const rawQuery = Array.isArray(params.q) ? params.q[0] ?? "" : params.q ?? "";
  const query = rawQuery.trim().toLocaleLowerCase();
  const employees = scopedEmployees.filter((employee) =>
    !query || [employee.name_th, employee.name_en, employee.employee_code, employee.department].some((value) => value?.toLocaleLowerCase().includes(query)),
  );

  return (
    <>
      <DashboardTopbar title={t("title")} subtitle={t("subtitle")} />
      <main className="flex-1 px-6 py-6">
        <Card>
          <CardContent className="space-y-4 p-6">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <form action="/dashboard/employees" className="flex max-w-lg flex-1 gap-2">
                <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-navy-400" />
                <Input name="q" aria-label="ค้นหาพนักงานในขอบเขตของคุณ" defaultValue={rawQuery} placeholder="Search by name, code, or department" className="pl-9" />
                </div>
                <Button type="submit" variant="outline" size="sm">ค้นหา</Button>
              </form>
              <div className="flex gap-2">
                <Button asChild variant="outline" size="sm">
                  <a href="/api/analytics/export?dataset=employees&days=30">
                    <Download className="h-3.5 w-3.5" />
                    Export Excel
                  </a>
                </Button>
              </div>
            </div>

            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("name")}</TableHead>
                  <TableHead>{t("code")}</TableHead>
                  <TableHead>{t("department")}</TableHead>
                  <TableHead>{t("position")}</TableHead>
                  <TableHead>{t("role")}</TableHead>
                  {access.canViewPayroll && <TableHead>Salary</TableHead>}
                  <TableHead>Account status</TableHead>
                  <TableHead>{t("lineBound")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {employees.map((e) => {
                  const name = getEmployeeName(e, "en");
                  const initials = name
                    .split(" ")
                    .map((n) => n[0])
                    .slice(0, 2)
                    .join("");
                  return (
                    <TableRow key={e.id}>
                      <TableCell>
                        <div className="flex items-center gap-3">
                          <Avatar className="h-9 w-9">
                            <AvatarFallback className="bg-navy-900 text-white text-xs">
                              {initials}
                            </AvatarFallback>
                          </Avatar>
                          <div>
                            <div className="font-medium text-navy-900">{name}</div>
                            <div className="text-xs text-navy-500">{e.name_th}</div>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="font-mono text-xs text-navy-700">{e.employee_code}</TableCell>
                      <TableCell className="text-sm text-navy-700">{e.department}</TableCell>
                      <TableCell className="text-sm text-navy-700">{e.position}</TableCell>
                      <TableCell>
                        <Badge variant={ROLE_VARIANT[e.role]}>{e.role}</Badge>
                      </TableCell>
                      {access.canViewPayroll && <TableCell className="tabular-nums text-navy-700">
                        {e.base_salary ? formatCurrency(e.base_salary) : "-"}
                      </TableCell>}
                      <TableCell><Badge variant={e.account_status === "active" ? "muted" : "default"}>{e.account_status}</Badge></TableCell>
                      <TableCell>
                        {e.line_user_id ? (
                          <Badge variant="default">{t("yes")}</Badge>
                        ) : (
                          <Badge variant="muted">{t("no")}</Badge>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
                {employees.length === 0 && (
                  <TableRow><TableCell colSpan={access.canViewPayroll ? 8 : 7} className="py-8 text-center text-navy-500">ไม่พบพนักงานในขอบเขตของคุณ</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </main>
    </>
  );
}
