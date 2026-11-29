import { Download, MapPinned } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { DashboardTopbar } from "@/components/dashboard/topbar";
import { GeofenceMap } from "@/components/dashboard/geofence-map";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import { dashboardLogDate, getDashboardMonitoringData, validDashboardDate } from "@/lib/dashboard-monitoring";
import { formatTime } from "@/lib/utils";

export default async function AttendancePage({ searchParams }: { searchParams: Promise<{ date?: string | string[] }> }) {
  const access = await requireDashboardAccess();
  const [t, tCommon, data, params] = await Promise.all([
    getTranslations("dashboard.attendance"),
    getTranslations("common"),
    getDashboardMonitoringData(access),
    searchParams,
  ]);
  const { employees, logs, leaves, referenceDate } = data;
  const org = access.organization;
  const employeeMap = new Map(employees.map((e) => [e.id, e]));
  const today = validDashboardDate(params.date, referenceDate);
  const todayLogs = logs.filter((log) => dashboardLogDate(access, log.timestamp) === today);
  const points = todayLogs.filter((log) => log.type === "in").slice(0, 24).flatMap((log) => {
    const employee = employeeMap.get(log.employee_id);
    if (!employee || log.latitude == null || log.longitude == null) return [];
    return [{ id: log.id, lat: Number(log.latitude), lng: Number(log.longitude), label: getEmployeeName(employee, "en"), status: log.status }];
  });
  const eligible = employees.filter((employee) => employee.account_status === "active" && employee.role !== "executive");
  const presentIds = new Set(todayLogs.filter((log) => log.type === "in").map((log) => log.employee_id));
  const onLeaveIds = new Set(leaves.filter((leave) => leave.status === "approved" && leave.start_date <= today && leave.end_date >= today).map((leave) => leave.employee_id));
  const absent = eligible.filter((employee) => !presentIds.has(employee.id) && !onLeaveIds.has(employee.id)).length;

  return (
    <>
      <DashboardTopbar title={t("title")} subtitle={`${t("subtitle")} · ${today}`} />
      <main className="flex-1 px-6 py-6">
        <div className="grid gap-4 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader className="flex-row flex-wrap items-center justify-between gap-4 space-y-0">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <MapPinned className="h-4 w-4 text-orange-500" />
                  {t("map")}
                </CardTitle>
                <CardDescription>
                  {org.name} · radius {org.geofence_radius}m
                </CardDescription>
              </div>
              <Badge variant="default">{points.length} GPS clock-ins</Badge>
            </CardHeader>
            <CardContent>
              <GeofenceMap
                centerLat={Number(org.geofence_lat ?? 13.740198598326677)}
                centerLng={Number(org.geofence_lng ?? 100.56227944249513)}
                radiusM={Number(org.geofence_radius)}
                points={points}
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Attendance summary</CardTitle>
              <CardDescription>{today} · {access.scope === "team" ? "Your team" : "Your organization"}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <SummaryRow label="Clocked in" value={`${todayLogs.filter((l) => l.type === "in").length}`} />
              <SummaryRow label="Clocked out" value={`${todayLogs.filter((l) => l.type === "out").length}`} />
              <SummaryRow
                label="Late"
                value={`${todayLogs.filter((l) => l.status === "late").length}`}
                accent="warning"
              />
              <SummaryRow
                label="Absent"
                value={`${absent}`}
                accent="danger"
              />
            </CardContent>
          </Card>
        </div>

        <Card className="mt-6">
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-4 space-y-0">
            <div>
              <CardTitle>{t("today")} · {today}</CardTitle>
              <CardDescription>Clock-in / clock-out events for the selected date</CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <form action="/dashboard/attendance" className="flex items-center gap-2">
                <Input type="date" name="date" defaultValue={today} aria-label="วันที่ลงเวลา" className="w-auto" />
                <Button type="submit" variant="outline" size="sm">ดูวันที่</Button>
              </form>
              <Button asChild size="sm">
                <a href="/api/analytics/export?dataset=attendance&days=30">
                  <Download className="h-3.5 w-3.5" />
                  {tCommon("export")} Excel
                </a>
              </Button>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("name")}</TableHead>
                  <TableHead>{t("time")}</TableHead>
                  <TableHead>{t("type")}</TableHead>
                  <TableHead>{t("status")}</TableHead>
                  <TableHead>{t("location")}</TableHead>
                  <TableHead>IP</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {todayLogs.slice(0, 100).map((l) => {
                  const emp = employeeMap.get(l.employee_id);
                  if (!emp) return null;
                  return (
                    <TableRow key={l.id}>
                      <TableCell>
                        <div>
                          <div className="font-medium text-navy-900">{getEmployeeName(emp, "en")}</div>
                          <div className="text-xs text-navy-500">
                            {emp.employee_code} · {emp.department}
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="tabular-nums text-navy-700">
                        {formatTime(l.timestamp)}
                      </TableCell>
                      <TableCell>
                        <Badge variant={l.type === "in" ? "default" : "muted"}>
                          {l.type === "in" ? t("checkIn") : t("checkOut")}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            l.status === "late" ? "default" : "muted"
                          }
                        >
                          {l.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs text-navy-500 tabular-nums">
                        {l.latitude == null || l.longitude == null ? "—" : `${Number(l.latitude).toFixed(4)}, ${Number(l.longitude).toFixed(4)}`}
                      </TableCell>
                      <TableCell className="text-xs text-navy-500">{l.ip_address ?? "-"}</TableCell>
                    </TableRow>
                  );
                })}
                {todayLogs.length === 0 && <TableRow><TableCell colSpan={6} className="py-8 text-center text-navy-500">ยังไม่มีรายการลงเวลาในวันที่เลือก</TableCell></TableRow>}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </main>
    </>
  );
}

function SummaryRow({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent?: "warning" | "danger";
}) {
  return (
    <div className="flex items-center justify-between border-b border-navy-100 pb-3 last:border-0 last:pb-0">
      <span className="text-sm text-navy-500">{label}</span>
      <span
        className={`text-2xl font-semibold tabular-nums ${
          accent === "warning"
            ? "text-orange-600"
            : accent === "danger"
              ? "text-orange-700"
              : "text-navy-900"
        }`}
      >
        {value}
      </span>
    </div>
  );
}
