import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHeader } from "@/features/admin/page-header";
import { verifyAdminSession } from "@/features/admin-auth/session";
import { AdminSettingsForm } from "@/features/settings/admin-settings-form";
import { listAdminOperators } from "@/services/admin-operators";
import { getAdminSettings, getDataEntryProgress } from "@/services/settings";

export const metadata: Metadata = { title: "Admin settings" };

export default async function AdminSettingsPage() {
  const admin = await verifyAdminSession();
  if (!admin.isRoot) redirect("/admin");

  const [settings, operators, dataEntry] = await Promise.all([
    getAdminSettings(),
    listAdminOperators(),
    getDataEntryProgress(),
  ]);

  return (
    <div className="w-full">
      <PageHeader
        title="Admin settings"
        description="Maintenance mode, employee logins, data entry progress, objection emails, and login session reset."
      />
      <AdminSettingsForm initial={settings} operators={operators} dataEntry={dataEntry} />
    </div>
  );
}
