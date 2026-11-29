import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRight, Building2 } from "lucide-react";
import { DashboardTopbar } from "@/components/dashboard/topbar";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireDashboardAccess } from "@/lib/dashboard-access";

export default async function SetupPage() {
  const access = await requireDashboardAccess();
  if (access.scope !== "organization" || !access.canManageOrganization) notFound();
  return (
    <>
      <DashboardTopbar title="เริ่มใช้งานองค์กร" subtitle="ตรวจข้อมูลและเตรียมทีมให้พร้อมใช้งาน" />
      <main className="flex-1 px-6 py-6">
        <Card className="mx-auto max-w-3xl">
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Building2 className="h-5 w-5 text-orange-500" />{access.organization.business_name || access.organization.name}</CardTitle>
            <CardDescription>บัญชี Dashboard เชื่อมกับองค์กรนี้แล้ว</CardDescription>
          </CardHeader>
          <CardContent className="space-y-6 p-6">
            <div><h2 className="font-semibold text-navy-900">ตั้งจุดลงเวลา</h2><p className="mt-2 text-sm text-navy-500">เจ้าขององค์กรและ HR สามารถตั้งพิกัด รัศมี และเปิด geofence ในหน้าการตั้งค่า</p></div>
            <div><h2 className="font-semibold text-navy-900">เชิญพนักงานเข้าทีม</h2><p className="mt-2 text-sm text-navy-500">หัวหน้าแชร์ลิงก์ / QR เชิญจากหน้าเชิญพนักงานใน LINE เมื่อพนักงานลงทะเบียนและได้รับอนุมัติ ข้อมูลจะปรากฏใน Dashboard ตามทีมที่ดูแล</p></div>
            <div className="flex flex-wrap gap-2">
              <Button asChild><Link href="/dashboard/settings">การตั้งค่าองค์กร<ArrowRight className="h-4 w-4" /></Link></Button>
              <Button asChild variant="outline"><Link href="/dashboard/employees">ดูพนักงาน</Link></Button>
              <Button asChild variant="outline"><Link href="/liff/invite">เปิดหน้าเชิญใน LINE</Link></Button>
            </div>
          </CardContent>
        </Card>
      </main>
    </>
  );
}
