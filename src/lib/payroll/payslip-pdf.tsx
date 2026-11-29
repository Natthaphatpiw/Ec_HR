import "server-only";

import path from "node:path";
import { Children, type ReactNode } from "react";
import {
  Document,
  Font,
  Page,
  StyleSheet,
  Text,
  View,
  renderToBuffer,
  type TextProps,
} from "@react-pdf/renderer";
import type { Employee, Organization } from "@/lib/types";
import type { PayrollPresentation } from "@/lib/payroll/presentation";

const NAVY_900 = "#0F172A";
const NAVY_700 = "#334155";
const NAVY_500 = "#64748B";
const NAVY_100 = "#E2E8F0";
const NAVY_50 = "#F8FAFC";
const ORANGE_400 = "#FB923C";
const ORANGE_50 = "#FFF7ED";
const WHITE = "#FFFFFF";

let fontsRegistered = false;

function registerFonts(): void {
  if (fontsRegistered) return;
  const fontDirectory = path.join(
    process.cwd(),
    "node_modules",
    "@fontsource",
    "sarabun",
    "files",
  );
  Font.register({
    family: "SarabunThai",
    fonts: [
      {
        src: path.join(fontDirectory, "sarabun-thai-400-normal.woff"),
        fontWeight: 400,
      },
      {
        src: path.join(fontDirectory, "sarabun-thai-600-normal.woff"),
        fontWeight: 600,
      },
      {
        src: path.join(fontDirectory, "sarabun-thai-700-normal.woff"),
        fontWeight: 700,
      },
    ],
  });
  Font.registerHyphenationCallback((word) => [word]);
  fontsRegistered = true;
}

const styles = StyleSheet.create({
  page: {
    backgroundColor: WHITE,
    color: NAVY_900,
    fontFamily: "Helvetica",
    fontSize: 9,
    paddingBottom: 32,
  },
  header: {
    backgroundColor: NAVY_900,
    color: WHITE,
    paddingHorizontal: 32,
    paddingVertical: 24,
  },
  brandRow: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
  },
  brand: {
    fontSize: 18,
    fontWeight: 700,
    letterSpacing: 0.8,
  },
  brandAccent: {
    color: ORANGE_400,
  },
  confidential: {
    borderColor: ORANGE_400,
    borderRadius: 10,
    borderWidth: 1,
    color: WHITE,
    fontSize: 7.5,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  headerDetails: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 18,
  },
  companyBlock: {
    width: "62%",
  },
  documentBlock: {
    alignItems: "flex-end",
    width: "34%",
  },
  companyName: {
    fontSize: 12,
    fontWeight: 600,
  },
  mutedOnDark: {
    color: "#CBD5E1",
    fontSize: 8,
    marginTop: 4,
  },
  documentTitle: {
    fontSize: 14,
    fontWeight: 700,
  },
  period: {
    color: ORANGE_400,
    fontSize: 10,
    fontWeight: 600,
    marginTop: 5,
  },
  body: {
    paddingHorizontal: 32,
    paddingTop: 22,
  },
  sectionLabel: {
    color: NAVY_500,
    fontSize: 7.5,
    fontWeight: 700,
    letterSpacing: 0.8,
    marginBottom: 8,
  },
  employeeCard: {
    backgroundColor: NAVY_50,
    borderColor: NAVY_100,
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    marginBottom: 18,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  infoCell: {
    marginBottom: 8,
    paddingRight: 12,
    width: "50%",
  },
  infoCellLastRow: {
    marginBottom: 0,
  },
  infoLabel: {
    color: NAVY_500,
    fontSize: 7.5,
    marginBottom: 3,
  },
  infoValue: {
    color: NAVY_900,
    fontSize: 9.5,
    fontWeight: 600,
  },
  columns: {
    flexDirection: "row",
    gap: 16,
  },
  column: {
    borderColor: NAVY_100,
    borderRadius: 8,
    borderWidth: 1,
    overflow: "hidden",
    width: "50%",
  },
  columnHeader: {
    backgroundColor: NAVY_50,
    borderBottomColor: NAVY_100,
    borderBottomWidth: 1,
    paddingHorizontal: 13,
    paddingVertical: 9,
  },
  columnTitle: {
    fontSize: 9.5,
    fontWeight: 700,
  },
  moneyRows: {
    paddingHorizontal: 13,
    paddingVertical: 7,
  },
  moneyRow: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: 24,
  },
  moneyLabel: {
    color: NAVY_700,
    width: "62%",
  },
  moneyValue: {
    color: NAVY_900,
    fontSize: 9.5,
    textAlign: "right",
    width: "38%",
  },
  columnTotal: {
    borderTopColor: NAVY_100,
    borderTopWidth: 1,
    flexDirection: "row",
    justifyContent: "space-between",
    marginHorizontal: 13,
    paddingVertical: 9,
  },
  totalLabel: {
    fontWeight: 700,
  },
  totalValue: {
    fontSize: 10,
    fontWeight: 700,
    textAlign: "right",
  },
  netCard: {
    alignItems: "center",
    backgroundColor: ORANGE_50,
    borderColor: ORANGE_400,
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 18,
    paddingHorizontal: 16,
    paddingVertical: 13,
  },
  netLabel: {
    color: NAVY_700,
    fontSize: 9,
  },
  netValue: {
    color: NAVY_900,
    fontSize: 18,
    fontWeight: 700,
  },
  notes: {
    borderColor: NAVY_100,
    borderRadius: 8,
    borderWidth: 1,
    marginTop: 18,
    padding: 13,
  },
  note: {
    color: NAVY_500,
    fontSize: 7.5,
    lineHeight: 1.55,
    marginTop: 4,
  },
  auditRow: {
    borderTopColor: NAVY_100,
    borderTopWidth: 1,
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 20,
    paddingTop: 12,
  },
  auditText: {
    color: NAVY_500,
    fontSize: 7,
    lineHeight: 1.45,
  },
  auditLeft: {
    width: "65%",
  },
  auditRight: {
    textAlign: "right",
    width: "32%",
  },
  footer: {
    bottom: 13,
    color: NAVY_500,
    fontSize: 6.5,
    left: 32,
    position: "absolute",
    right: 32,
    textAlign: "center",
  },
});

type MixedTextProps = Omit<TextProps, "children"> & {
  children: ReactNode;
};

function MixedText({ children, ...props }: MixedTextProps) {
  const value = Children.toArray(children)
    .map((child) => (typeof child === "string" || typeof child === "number" ? String(child) : ""))
    .join("");
  const runs = value.split(/([\u0E00-\u0E7F]+)/g).filter(Boolean);
  return (
    <Text {...props}>
      {runs.map((run, index) => (
        <Text
          key={`${index}-${run}`}
          style={/[\u0E00-\u0E7F]/.test(run) ? { fontFamily: "SarabunThai" } : undefined}
        >
          {run}
        </Text>
      ))}
    </Text>
  );
}

function formatMoney(value: number): string {
  return new Intl.NumberFormat("th-TH", {
    currency: "THB",
    currencyDisplay: "code",
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
    style: "currency",
  })
    .format(value)
    .replace("THB", "THB ");
}

function formatPeriod(monthYear: string): string {
  const [year, month] = monthYear.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, 15));
  return new Intl.DateTimeFormat("th-TH", {
    month: "long",
    timeZone: "UTC",
    year: "numeric",
  }).format(date);
}

function formatDate(value: string | null): string {
  if (!value) return "-";
  return new Intl.DateTimeFormat("th-TH", {
    day: "2-digit",
    month: "short",
    timeZone: "Asia/Bangkok",
    year: "numeric",
  }).format(new Date(value));
}

function displayEmployeeName(employee: Employee): string {
  return employee.name_th || employee.name_en || employee.name_zh || "ไม่ระบุชื่อ";
}

function displayOrganizationName(organization: Organization): string {
  return organization.business_name || organization.name;
}

function maskBankAccount(value: string | null): string {
  if (!value) return "-";
  const compact = value.replace(/\s+/g, "");
  if (compact.length <= 4) return compact;
  return `${"*".repeat(Math.min(6, compact.length - 4))}${compact.slice(-4)}`;
}

function statusLabel(status: PayrollPresentation["calculationStatus"]): string {
  switch (status) {
    case "reviewed":
      return "ตรวจทานแล้ว";
    case "file_ready":
      return "พร้อมจัดทำไฟล์";
    case "paid":
      return "จ่ายแล้ว";
    case "void":
      return "ยกเลิก";
    default:
      return "ประมาณการ";
  }
}

function MoneyRow({ label, value }: { label: string; value: number }) {
  return (
    <View style={styles.moneyRow}>
      <MixedText style={styles.moneyLabel}>{label}</MixedText>
      <MixedText style={styles.moneyValue}>{formatMoney(value)}</MixedText>
    </View>
  );
}

function InfoCell({
  label,
  value,
  lastRow = false,
}: {
  label: string;
  value: string;
  lastRow?: boolean;
}) {
  return (
    <View style={[styles.infoCell, lastRow ? styles.infoCellLastRow : {}]}>
      <MixedText style={styles.infoLabel}>{label}</MixedText>
      <MixedText style={styles.infoValue}>{value}</MixedText>
    </View>
  );
}

function PayslipDocument({
  employee,
  organization,
  payroll,
}: {
  employee: Employee;
  organization: Organization;
  payroll: PayrollPresentation;
}) {
  const earnings = [
    { label: "เงินเดือนพื้นฐาน", value: payroll.basePay },
    { label: "ค่าตอบแทนประจำ", value: payroll.allowancePay },
    { label: "ค่าล่วงเวลา", value: payroll.overtimePay },
    { label: "โบนัส", value: payroll.bonusPay },
    { label: "รายได้อื่น", value: payroll.otherIncome },
  ].filter((item, index) => index === 0 || item.value !== 0);
  const deductions = [
    { label: "ประกันสังคมพนักงาน", value: payroll.employeeSso },
    { label: "ภาษีเงินได้หัก ณ ที่จ่าย", value: payroll.withholdingTax },
    { label: "รายการหักอื่น", value: payroll.otherDeductions },
  ].filter((item, index) => index < 2 || item.value !== 0);
  const totalDeductions =
    payroll.employeeSso + payroll.withholdingTax + payroll.otherDeductions;

  return (
    <Document
      author="EC AIHR by eCloudtec Thailand"
      creator="EC AIHR"
      subject={`Payslip ${payroll.monthYear}`}
      title={`Payslip ${employee.employee_code ?? employee.id} ${payroll.monthYear}`}
    >
      <Page size="A4" style={styles.page}>
        <View style={styles.header}>
          <View style={styles.brandRow}>
            <Text style={styles.brand}>
              EC AIHR <Text style={styles.brandAccent}>PAYROLL</Text>
            </Text>
            <MixedText style={styles.confidential}>เอกสารลับ / CONFIDENTIAL</MixedText>
          </View>
          <View style={styles.headerDetails}>
            <View style={styles.companyBlock}>
              <MixedText style={styles.companyName}>
                {displayOrganizationName(organization)}
              </MixedText>
              <MixedText style={styles.mutedOnDark}>
                {organization.thai_tax_id
                  ? `เลขประจำตัวผู้เสียภาษี ${organization.thai_tax_id}`
                  : "เลขประจำตัวผู้เสียภาษี -"}
              </MixedText>
            </View>
            <View style={styles.documentBlock}>
              <MixedText style={styles.documentTitle}>สลิปเงินเดือน / PAYSLIP</MixedText>
              <MixedText style={styles.period}>{formatPeriod(payroll.monthYear)}</MixedText>
            </View>
          </View>
        </View>

        <View style={styles.body}>
          <MixedText style={styles.sectionLabel}>ข้อมูลพนักงาน / EMPLOYEE DETAILS</MixedText>
          <View style={styles.employeeCard}>
            <InfoCell label="ชื่อ-นามสกุล" value={displayEmployeeName(employee)} />
            <InfoCell label="รหัสพนักงาน" value={employee.employee_code ?? "-"} />
            <InfoCell
              label="แผนก / ตำแหน่ง"
              value={[employee.department, employee.position || employee.job_title]
                .filter(Boolean)
                .join(" / ") || "-"}
              lastRow
            />
            <InfoCell
              label="บัญชีรับเงิน"
              value={maskBankAccount(employee.bank_account)}
              lastRow
            />
          </View>

          <View style={styles.columns}>
            <View style={styles.column}>
              <View style={styles.columnHeader}>
                <MixedText style={styles.columnTitle}>รายได้ / EARNINGS</MixedText>
              </View>
              <View style={styles.moneyRows}>
                {earnings.map((item) => (
                  <MoneyRow key={item.label} label={item.label} value={item.value} />
                ))}
              </View>
              <View style={styles.columnTotal}>
                <MixedText style={styles.totalLabel}>รายได้รวม</MixedText>
                <MixedText style={styles.totalValue}>{formatMoney(payroll.grossPay)}</MixedText>
              </View>
            </View>

            <View style={styles.column}>
              <View style={styles.columnHeader}>
                <MixedText style={styles.columnTitle}>รายการหัก / DEDUCTIONS</MixedText>
              </View>
              <View style={styles.moneyRows}>
                {deductions.map((item) => (
                  <MoneyRow key={item.label} label={item.label} value={item.value} />
                ))}
              </View>
              <View style={styles.columnTotal}>
                <MixedText style={styles.totalLabel}>รายการหักรวม</MixedText>
                <MixedText style={styles.totalValue}>{formatMoney(totalDeductions)}</MixedText>
              </View>
            </View>
          </View>

          <View style={styles.netCard}>
            <View>
              <MixedText style={styles.netLabel}>เงินได้สุทธิ / NET PAY</MixedText>
              <MixedText style={styles.note}>
                เงินสมทบนายจ้าง {formatMoney(payroll.employerSso)} ไม่หักจากเงินได้สุทธิ
              </MixedText>
            </View>
            <MixedText style={styles.netValue}>{formatMoney(payroll.netPay)}</MixedText>
          </View>

          <View style={styles.notes}>
            <MixedText style={styles.sectionLabel}>หมายเหตุการคำนวณ / CALCULATION NOTES</MixedText>
            <MixedText style={styles.note}>
              ประกันสังคมพนักงาน {formatMoney(payroll.employeeSso)}
              {payroll.ssoRatePct !== null
                ? ` คำนวณด้วยอัตรา ${payroll.ssoRatePct}% จากฐาน ${formatMoney(payroll.ssoWageBase ?? 0)}`
                : ""}
            </MixedText>
            <MixedText style={styles.note}>
              ภาษีเงินได้หัก ณ ที่จ่าย {formatMoney(payroll.withholdingTax)} ตามวิธี{" "}
              {payroll.taxMethod.replaceAll("_", " ")}
            </MixedText>
            <MixedText style={styles.note}>
              เอกสารนี้สร้างจากผลเงินเดือนที่บันทึกในระบบ โปรดติดต่อฝ่ายบุคคลหากข้อมูลไม่ถูกต้อง
            </MixedText>
          </View>

          <View style={styles.auditRow}>
            <View style={styles.auditLeft}>
              <MixedText style={styles.auditText}>
                เลขอ้างอิง: {payroll.id}
              </MixedText>
              <MixedText style={styles.auditText}>
                Calculation version: {payroll.calculationVersion}
              </MixedText>
            </View>
            <View style={styles.auditRight}>
              <MixedText style={styles.auditText}>
                สถานะ: {statusLabel(payroll.calculationStatus)}
              </MixedText>
              <MixedText style={styles.auditText}>
                วันที่คำนวณ: {formatDate(payroll.calculatedAt)}
              </MixedText>
              <MixedText style={styles.auditText}>
                วันที่ตรวจทาน: {formatDate(payroll.reviewedAt)}
              </MixedText>
            </View>
          </View>
        </View>

        <MixedText
          fixed
          render={({ pageNumber, totalPages }) =>
            `EC AIHR by eCloudtec Thailand | Page ${pageNumber} of ${totalPages}`
          }
          style={styles.footer}
        >
          {""}
        </MixedText>
      </Page>
    </Document>
  );
}

export async function buildPayslipPdf(input: {
  employee: Employee;
  organization: Organization;
  payroll: PayrollPresentation;
}): Promise<Buffer> {
  registerFonts();
  return renderToBuffer(<PayslipDocument {...input} />);
}

export function payslipFilename(employee: Employee, monthYear: string): string {
  const employeeCode = (employee.employee_code ?? employee.id.slice(0, 8))
    .replace(/[^a-zA-Z0-9_-]/g, "-")
    .slice(0, 32);
  return `EC-AIHR-Payslip-${employeeCode}-${monthYear}.pdf`;
}
