"use client";

import { LogOut, Menu, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { logoutAction } from "@/app/login/actions";
import { useDashboardNavigation } from "@/components/dashboard/dashboard-shell";
import { LanguageSwitcher } from "@/components/language-switcher";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";

export function DashboardTopbar({ title, subtitle }: { title: string; subtitle?: string }) {
  const navigation = useDashboardNavigation();
  const { identity } = navigation;
  const initials = identity.displayName.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "HR";

  return (
    <div className="sticky top-0 z-30 border-b border-navy-100 bg-white/95 backdrop-blur supports-[backdrop-filter]:bg-white/85">
      <div className="flex h-16 items-center gap-1.5 px-3 sm:gap-2 sm:px-4 lg:px-6">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="lg:hidden"
          aria-label="เปิดเมนู"
          onClick={navigation.openMobile}
        >
          <Menu className="h-5 w-5" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="hidden lg:inline-flex"
          aria-label={navigation.collapsed ? "ขยายเมนู" : "ย่อเมนู"}
          title={navigation.collapsed ? "ขยายเมนู" : "ย่อเมนู"}
          onClick={navigation.toggleCollapsed}
        >
          {navigation.collapsed ? (
            <PanelLeftOpen className="h-5 w-5" />
          ) : (
            <PanelLeftClose className="h-5 w-5" />
          )}
        </Button>
        <div className="min-w-0 flex-1 pl-1">
          <h1 className="text-lg font-semibold tracking-tight text-navy-900 truncate">{title}</h1>
          <p className="hidden truncate text-xs text-navy-500 sm:block">
            {identity.organizationName} · {identity.scope === "team" ? "ทีมของคุณ" : "ทั้งองค์กร"}
            {subtitle ? ` · ${subtitle}` : ""}
          </p>
        </div>
        <div className="hidden sm:block">
          <LanguageSwitcher variant="outline" />
        </div>
        <span className="hidden max-w-36 truncate text-sm text-navy-700 xl:block">{identity.displayName}</span>
        <Avatar className="hidden h-9 w-9 sm:flex" title={identity.displayName}>
          <AvatarFallback className="bg-navy-900 text-white">{initials}</AvatarFallback>
        </Avatar>
        <form action={logoutAction}>
          <Button
            variant="ghost"
            size="icon"
            type="submit"
            className="hidden sm:inline-flex"
            aria-label="ออกจากระบบ"
            title="ออกจากระบบ"
          >
            <LogOut className="h-4 w-4" />
          </Button>
        </form>
      </div>
    </div>
  );
}
