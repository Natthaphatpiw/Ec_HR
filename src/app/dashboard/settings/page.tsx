import { notFound } from "next/navigation";
import { Building2, MapPinned } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { DashboardTopbar } from "@/components/dashboard/topbar";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { GeofenceSettingsForm } from "@/components/dashboard/geofence-settings-form";
import { requireDashboardAccess } from "@/lib/dashboard-access";

export default async function SettingsPage() {
  const access = await requireDashboardAccess();
  if (access.scope !== "organization") notFound();
  const t = await getTranslations("dashboard.settings");
  const org = access.organization;
  const canEdit = access.canManageOrganization && !access.readOnlyDemo;

  return (
    <>
      <DashboardTopbar title={t("title")} subtitle={canEdit ? "จัดการสถานที่ลงเวลาขององค์กร" : "ข้อมูลการตั้งค่าองค์กร · อ่านอย่างเดียว"} />
      <main className="flex-1 space-y-6 px-6 py-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Building2 className="h-4 w-4 text-orange-500" />{t("factoryProfile")}</CardTitle>
            <CardDescription>ข้อมูลขององค์กรที่เชื่อมกับบัญชี Dashboard นี้</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-6 p-6 sm:grid-cols-2">
            <Detail label={t("factoryName")} value={org.business_name || org.name} />
            <Detail label={t("thaiTaxId")} value={org.thai_tax_id || "—"} />
            <Detail label={t("timezone")} value={org.timezone} />
            <Detail label="ขอบเขตข้อมูล" value="ทั้งองค์กร" />
          </CardContent>
        </Card>
        <div className="flex items-center gap-2 text-sm font-semibold text-navy-900"><MapPinned className="h-4 w-4 text-orange-500" />{t("geofence")}</div>
        <GeofenceSettingsForm
          organizationName={org.business_name || org.name}
          canEdit={canEdit}
          initialEnabled={org.geofence_enabled}
          initialLatitude={finiteNumber(org.geofence_lat)}
          initialLongitude={finiteNumber(org.geofence_lng)}
          initialRadiusM={finiteNumber(org.geofence_radius) ?? 100}
        />
        {!canEdit && <p className="text-sm text-navy-500">บัญชีนี้ดูการตั้งค่าได้ การแก้ไขต้องใช้สิทธิ์เจ้าขององค์กรหรือ HR</p>}
      </main>
    </>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return <div><p className="text-xs text-navy-500">{label}</p><p className="mt-2 text-sm font-medium text-navy-900">{value}</p></div>;
}

function finiteNumber(value: number | null): number | null {
  return value == null || !Number.isFinite(Number(value)) ? null : Number(value);
}
