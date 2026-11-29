import type { Metadata } from "next";
import Link from "next/link";
import { LockKeyhole, MessageCircle, ArrowLeft } from "lucide-react";
import { redirect } from "next/navigation";
import { BrandMark } from "@/components/brand-mark";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getDashboardAuthState } from "@/lib/dashboard-auth-config";
import { getDashboardAccess } from "@/lib/dashboard-access";
import { isLineWebLoginConfigured, safeDashboardNext } from "@/lib/line-web-login";
import { loginAction } from "./actions";

export const metadata: Metadata = { title: "Dashboard sign in" };

type LoginSearchParams = { error?: string | string[]; next?: string | string[] };
function first(value: string | string[] | undefined): string { return Array.isArray(value) ? value[0] ?? "" : value ?? ""; }

export default async function LoginPage({ searchParams }: { searchParams: Promise<LoginSearchParams> }) {
  const params = await searchParams;
  const nextPath = safeDashboardNext(first(params.next));
  const access = await getDashboardAccess();
  if (access) redirect(nextPath);
  const auth = getDashboardAuthState();
  const lineConfigured = isLineWebLoginConfigured();
  const error = first(params.error);

  return (
    <main className="flex min-h-screen items-center justify-center bg-white px-4 py-12">
      <div className="w-full max-w-md space-y-6">
        <div className="flex justify-center"><BrandMark href="/" size="lg" /></div>
        <Card>
          <CardHeader className="items-center text-center">
            <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-xl bg-navy-900 text-orange-400"><LockKeyhole className="h-5 w-5" /></div>
            <CardTitle className="text-xl">เข้าสู่ Dashboard ของคุณ</CardTitle>
            <CardDescription>ใช้บัญชี LINE ที่ลงทะเบียนกับองค์กร หัวหน้าเห็นทีมที่ดูแล ส่วนเจ้าขององค์กร HR และผู้บริหารเห็นข้อมูลตามสิทธิ์</CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            {error && error !== "credentials" && error !== "config" && (
              <p role="alert" className="rounded-lg border border-orange-200 bg-orange-50 p-4 text-sm text-navy-700">เข้าสู่ระบบ LINE ไม่สำเร็จ กรุณาลองใหม่ และตรวจว่าบัญชีได้รับอนุมัติพร้อมสิทธิ์หัวหน้า HR หรือผู้บริหารแล้ว</p>
            )}
            {lineConfigured ? (
              <Button asChild className="w-full"><Link href={"/api/auth/line/login?next=" + encodeURIComponent(nextPath)}><MessageCircle className="h-4 w-4" />เข้าสู่ระบบด้วย LINE</Link></Button>
            ) : (
              <div className="space-y-3">
                <Button disabled className="w-full"><MessageCircle className="h-4 w-4" />เข้าสู่ระบบด้วย LINE</Button>
                <p className="text-sm text-navy-500">ระบบเข้าสู่เว็บด้วย LINE ยังไม่พร้อม กรุณาติดต่อผู้ดูแลเพื่อตั้งค่าการเชื่อมต่อ</p>
              </div>
            )}
            <p className="text-xs leading-6 text-navy-500">องค์กรและทีมจะเชื่อมจากบัญชี LINE ของคุณโดยอัตโนมัติ ไม่ต้องเลือกบริษัทหรือกรอกรหัสทีม</p>
            <details open={error === "credentials" || error === "config"} className="border-t border-navy-100 pt-4">
              <summary className="cursor-pointer text-sm font-medium text-navy-700">บัญชีผู้ดูแลเดิม</summary>
              <div className="mt-4 space-y-4">
                {error === "credentials" && <p role="alert" className="rounded-lg border border-orange-200 bg-orange-50 p-4 text-sm text-navy-700">ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง</p>}
                {(error === "config" || auth.status === "misconfigured") && <p className="text-sm text-navy-500">บัญชีผู้ดูแลเดิมยังไม่ได้ตั้งค่าครบ หากใช้บัญชี LINE ให้เข้าสู่ระบบด้วยปุ่มด้านบน</p>}
                <form action={loginAction} className="space-y-4">
                  <input type="hidden" name="next" value={nextPath} />
                  <div className="space-y-2"><Label htmlFor="username">ชื่อผู้ใช้</Label><Input id="username" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required disabled={auth.status !== "enabled"} /></div>
                  <div className="space-y-2"><Label htmlFor="password">รหัสผ่าน</Label><Input id="password" name="password" type="password" autoComplete="current-password" required disabled={auth.status !== "enabled"} /></div>
                  <Button type="submit" variant="outline" className="w-full" disabled={auth.status !== "enabled"}>เข้าสู่ระบบผู้ดูแลเดิม</Button>
                </form>
              </div>
            </details>
          </CardContent>
        </Card>
        <div className="flex flex-wrap justify-center gap-4 text-sm">
          <Link href="/" className="flex items-center gap-2 text-navy-500 hover:text-orange-600"><ArrowLeft className="h-4 w-4" />กลับหน้าหลัก</Link>
          <Link href="/liff/register-supervisor" className="text-orange-600 hover:text-orange-700">เริ่มลงทะเบียนองค์กร</Link>
        </div>
      </div>
    </main>
  );
}
