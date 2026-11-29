import Link from "next/link";
import { ChevronLeft, ChevronRight, CalendarRange } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { DashboardTopbar } from "@/components/dashboard/topbar";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getEmployeeName } from "@/lib/data";
import { requireDashboardAccess } from "@/lib/dashboard-access";
import {
  dashboardReferenceDate,
  getDashboardSchedule,
  shiftDashboardDate,
  validDashboardDate,
} from "@/lib/dashboard-monitoring";
import { cn } from "@/lib/utils";

export default async function ShiftsPage({ searchParams }: { searchParams: Promise<{ week?: string | string[] }> }) {
  const access = await requireDashboardAccess();
  const [t, params] = await Promise.all([getTranslations("dashboard.shifts"), searchParams]);
  const today = dashboardReferenceDate(access);
  const selected = validDashboardDate(params.week, today);
  const dayOfWeek = new Date(selected + "T00:00:00Z").getUTCDay() || 7;
  const weekStart = shiftDashboardDate(selected, 1 - dayOfWeek);
  const weekEnd = shiftDashboardDate(weekStart, 6);
  const { employees, shifts, employeeShifts, scheduleEntries } = await getDashboardSchedule(access, weekStart, weekEnd);
  const shiftMap = new Map(shifts.map((shift) => [shift.id, shift]));
  const days = Array.from({ length: 7 }, (_, index) => shiftDashboardDate(weekStart, index));
  const labels = { work: "งาน", overtime: "OT", leave: "ลา" };

  return (
    <>
      <DashboardTopbar title={t("title")} subtitle="ติดตามกะและตารางที่พนักงาน / หัวหน้าบันทึกผ่าน LINE" />
      <main className="flex-1 space-y-6 px-6 py-6">
        <Card>
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-4 space-y-0">
            <div>
              <CardTitle>{weekStart} – {weekEnd}</CardTitle>
              <CardDescription>แสดงเฉพาะพนักงานในขอบเขตของคุณ การแก้ไขตารางทำผ่าน LINE</CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Button asChild variant="outline" size="icon" aria-label="สัปดาห์ก่อน">
                <Link href={"/dashboard/shifts?week=" + shiftDashboardDate(weekStart, -7)}><ChevronLeft className="h-4 w-4" /></Link>
              </Button>
              <Button asChild variant="outline" size="sm"><Link href="/dashboard/shifts">สัปดาห์นี้</Link></Button>
              <Button asChild variant="outline" size="icon" aria-label="สัปดาห์ถัดไป">
                <Link href={"/dashboard/shifts?week=" + shiftDashboardDate(weekStart, 7)}><ChevronRight className="h-4 w-4" /></Link>
              </Button>
            </div>
          </CardHeader>
          <CardContent className="overflow-x-auto p-0">
            <div className="min-w-[960px]">
              <div className="grid grid-cols-[200px_repeat(7,minmax(0,1fr))] border-b border-navy-100 bg-navy-50/50 text-xs font-semibold text-navy-500">
                <div className="px-4 py-4">พนักงาน</div>
                {days.map((date) => (
                  <div key={date} className={cn("border-l border-navy-100 px-3 py-4 text-center", date === today && "bg-orange-50 text-orange-700")}>
                    <div>{new Date(date + "T00:00:00Z").toLocaleDateString("th-TH", { weekday: "short", timeZone: "UTC" })}</div>
                    <div className="mt-1 text-sm font-semibold text-navy-900">{date.slice(5)}</div>
                  </div>
                ))}
              </div>
              {employees.map((employee) => (
                <div key={employee.id} className="grid grid-cols-[200px_repeat(7,minmax(0,1fr))] border-b border-navy-100 last:border-0">
                  <div className="px-4 py-4">
                    <div className="font-medium text-navy-900">{getEmployeeName(employee, "th")}</div>
                    <div className="mt-1 text-xs text-navy-500">{employee.employee_code || "รออนุมัติ"} · {employee.department || "—"}</div>
                  </div>
                  {days.map((date) => {
                    const assignment = employeeShifts.find((entry) => entry.employee_id === employee.id && entry.date === date);
                    const legacyShift = assignment ? shiftMap.get(assignment.shift_id) : undefined;
                    const entries = scheduleEntries.filter((entry) => entry.employee_id === employee.id && entry.date === date);
                    return (
                      <div key={date} className="space-y-2 border-l border-navy-100 p-2">
                        {legacyShift && <Badge variant="muted" className="rounded-lg">{legacyShift.name}</Badge>}
                        {entries.map((entry) => (
                          <div key={entry.id} className={cn("rounded-lg border p-2 text-xs", entry.is_supervisor_override ? "border-orange-200 bg-orange-50" : "border-navy-100 bg-white")}>
                            <div className="font-medium text-navy-900">{labels[entry.entry_type]} · {entry.hours} ชม.</div>
                            {entry.is_supervisor_override && <div className="mt-1 text-orange-700">หัวหน้าจัดให้</div>}
                            {entry.notes && <p className="mt-1 break-words text-navy-500">{entry.notes}</p>}
                          </div>
                        ))}
                        {!legacyShift && entries.length === 0 && <p className="py-4 text-center text-xs text-navy-300">—</p>}
                      </div>
                    );
                  })}
                </div>
              ))}
              {employees.length === 0 && <p className="p-6 text-center text-sm text-navy-500">ยังไม่มีพนักงานในขอบเขตของคุณ</p>}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><CalendarRange className="h-4 w-4 text-orange-500" />กะประจำองค์กร</CardTitle></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {shifts.map((shift) => (
              <div key={shift.id} className="rounded-lg border border-navy-100 p-4">
                <p className="text-sm font-medium text-navy-900">{shift.name}</p>
                <p className="mt-1 text-xs text-navy-500">{shift.start_time.slice(0, 5)} – {shift.end_time.slice(0, 5)} · พัก {shift.break_minutes} นาที</p>
              </div>
            ))}
            {shifts.length === 0 && <p className="text-sm text-navy-500">องค์กรยังไม่ได้กำหนดกะประจำ</p>}
          </CardContent>
        </Card>
      </main>
    </>
  );
}
