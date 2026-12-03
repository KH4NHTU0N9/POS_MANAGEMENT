"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  CheckCircle2,
  Globe,
  Mail,
  MessageSquare,
  Plus,
  Save,
  Send,
  Share2,
  Smartphone,
  Sparkles,
  X,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { useAdminBranch } from "@/components/AdminBranchContext";

type DeliveryLogDto = {
  id: string;
  customerName: string;
  recipient: string;
  renderedBody: string;
  status: string;
  providerRef: string | null;
  errorMessage: string | null;
  createdAt: string;
};

type CampaignDto = {
  id: string;
  name: string;
  channel: "ZALO_ZNS" | "SMS" | "EMAIL";
  segment: string;
  status: string;
  subject: string | null;
  templateContent: string;
  voucherBatch: { id: string; name: string; prefix: string } | null;
  targetCount: number;
  sentCount: number;
  failedCount: number;
  sentAt: string | null;
  logs: DeliveryLogDto[];
};

type MarketingTab = "campaigns" | "zma" | "website" | "facebook";

type ZnsQuickTemplate = {
  id: string;
  label: string;
  segment: string;
  name: string;
  templateContent: string;
};

const ZNS_QUICK_TEMPLATES: ZnsQuickTemplate[] = [
  {
    id: "thanks",
    label: "1. Cảm ơn thanh toán",
    segment: "ALL_CUSTOMERS",
    name: "ZNS Cảm ơn khách thanh toán tại quán",
    templateContent:
      "Cảm ơn {{customerName}} đã dùng bữa tại {{branchName}}! Điểm tích lũy hiện tại: {{points}}. Hẹn gặp lại quý khách!",
  },
  {
    id: "loyalty",
    label: "2. Tích điểm & Hạng thẻ",
    segment: "EXPIRING_POINTS",
    name: "ZNS Thông báo tích điểm & ưu đãi thành viên",
    templateContent:
      "Chào {{customerName}}, bạn đang có {{points}} điểm tại {{branchName}}. Dùng mã {{voucherCode}} cho đơn tiếp theo nhé!",
  },
  {
    id: "birthday",
    label: "3. Chúc mừng sinh nhật",
    segment: "BIRTHDAY",
    name: "ZNS Chúc mừng sinh nhật tặng Voucher",
    templateContent:
      "Chúc mừng sinh nhật {{customerName}}! {{branchName}} gửi tặng mã ưu đãi {{voucherCode}} nhân dịp đặc biệt của bạn.",
  },
  {
    id: "booking",
    label: "4. Xác nhận đặt bàn",
    segment: "ALL_CUSTOMERS",
    name: "ZNS Xác nhận lịch đặt bàn trước",
    templateContent:
      "Chào {{customerName}}, {{branchName}} đã ghi nhận đặt bàn của quý khách. Vui lòng xuất trình SĐT khi tới quán!",
  },
  {
    id: "delivery",
    label: "5. Cập nhật đơn giao hàng",
    segment: "ALL_CUSTOMERS",
    name: "ZNS Xác nhận đơn giao hàng",
    templateContent:
      "Đơn hàng của {{customerName}} tại {{branchName}} đang được giao. Cảm ơn quý khách (Điểm TV: {{points}}).",
  },
  {
    id: "winback",
    label: "6. Chăm sóc khách > 30 ngày",
    segment: "INACTIVE_30D",
    name: "ZNS Mời khách quay lại sau 30 ngày",
    templateContent:
      "Lâu rồi chưa gặp {{customerName}}! Ghé {{branchName}} tuần này và nhập mã {{voucherCode}} để nhận ưu đãi riêng nhé.",
  },
];

type ChannelChannelConfig = {
  zma: { enabled: boolean; appId: string; oaId: string; welcomeVoucher: string };
  website: { enabled: boolean; storeSlug: string; customDomain: string; autoConfirmOrder: boolean };
  facebook: { enabled: boolean; pageId: string; pageName: string; autoReply: string };
};

const DEFAULT_CHANNEL_CONFIG: ChannelChannelConfig = {
  zma: { enabled: false, appId: "", oaId: "", welcomeVoucher: "" },
  website: { enabled: true, storeSlug: "", customDomain: "", autoConfirmOrder: false },
  facebook: {
    enabled: false,
    pageId: "",
    pageName: "",
    autoReply: "Cảm ơn bạn đã nhắn tin! Vui lòng để lại SĐT để nhân viên hỗ trợ đặt bàn / đặt món.",
  },
};

const SEGMENT_LABELS: Record<string, string> = {
  ALL_CUSTOMERS: "Tất cả khách hàng",
  VIP: "Khách VIP / Vàng",
  BIRTHDAY: "Sinh nhật trong tháng",
  INACTIVE_30D: "Chưa quay lại > 30 ngày",
  EXPIRING_POINTS: "Điểm thưởng cao (≥ 50 điểm)",
};

export default function AdminMarketingPage() {
  const { user, effectiveBranchId, withBranchParam } = useAdminBranch();
  const isHqAdmin = Boolean(user?.role === "ADMIN" && !user.branchId);

  const [activeTab, setActiveTab] = useState<MarketingTab>("campaigns");
  const [campaigns, setCampaigns] = useState<CampaignDto[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [voucherBatches, setVoucherBatches] = useState<
    Array<{ id: string; name: string; prefix: string }>
  >([]);
  const [segmentCounts, setSegmentCounts] = useState<Record<string, number>>({});
  const [channelConfig, setChannelConfig] = useState<ChannelChannelConfig>(DEFAULT_CHANNEL_CONFIG);
  const [savingConfig, setSavingConfig] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [channel, setChannel] = useState<"ZALO_ZNS" | "SMS" | "EMAIL">("ZALO_ZNS");
  const [segment, setSegment] = useState("BIRTHDAY");
  const [subject, setSubject] = useState("");
  const [templateContent, setTemplateContent] = useState(
    "Chào {{customerName}}, {{branchName}} tặng bạn mã ưu đãi {{voucherCode}}! Điểm tích lũy hiện tại: {{points}}.",
  );
  const [voucherBatchId, setVoucherBatchId] = useState("");
  const [isGlobal, setIsGlobal] = useState(false);
  const [sending, setSending] = useState(false);

  const loadData = useCallback(async () => {
    const [mktRes, settingsRes] = await Promise.all([
      fetch(withBranchParam("/api/admin/marketing"), { cache: "no-store" }),
      fetch(withBranchParam("/api/admin/settings"), { cache: "no-store" }),
    ]);
    if (!mktRes.ok) throw new Error("Không thể tải danh sách chiến dịch Marketing");
    const data = (await mktRes.json()) as {
      campaigns: CampaignDto[];
      voucherBatches: Array<{ id: string; name: string; prefix: string }>;
      segmentCounts: Record<string, number>;
    };
    const list = data.campaigns ?? [];
    setCampaigns(list);
    setVoucherBatches(data.voucherBatches ?? []);
    setSegmentCounts(data.segmentCounts ?? {});
    if (list.length > 0 && !list.some((c) => c.id === selectedId)) {
      setSelectedId(list[0]!.id);
    }

    if (settingsRes.ok) {
      const sData = (await settingsRes.json()) as {
        settings?: Array<{ key: string; value: string; enabled: boolean }>;
      };
      const nextCfg: ChannelChannelConfig = {
        zma: { ...DEFAULT_CHANNEL_CONFIG.zma },
        website: { ...DEFAULT_CHANNEL_CONFIG.website },
        facebook: { ...DEFAULT_CHANNEL_CONFIG.facebook },
      };
      for (const s of sData.settings ?? []) {
        try {
          if (s.key === "marketing.zma" && s.value) {
            nextCfg.zma = { ...nextCfg.zma, ...JSON.parse(s.value), enabled: s.enabled };
          } else if (s.key === "marketing.website" && s.value) {
            nextCfg.website = { ...nextCfg.website, ...JSON.parse(s.value), enabled: s.enabled };
          } else if (s.key === "marketing.facebook" && s.value) {
            nextCfg.facebook = { ...nextCfg.facebook, ...JSON.parse(s.value), enabled: s.enabled };
          }
        } catch {
          // ignore malformed config JSON
        }
      }
      setChannelConfig(nextCfg);
    }
  }, [selectedId, withBranchParam]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      const tabParam = new URLSearchParams(window.location.search).get("tab");
      if (tabParam === "zma" || tabParam === "website" || tabParam === "facebook") {
        setActiveTab(tabParam);
      } else {
        setActiveTab("campaigns");
      }
    });
    return () => {
      active = false;
    };
  }, []);

  function switchTab(nextTab: MarketingTab) {
    setActiveTab(nextTab);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (nextTab === "campaigns") url.searchParams.delete("tab");
      else url.searchParams.set("tab", nextTab);
      window.history.replaceState({}, "", url.toString());
    }
  }

  async function saveChannelSetting(channelKey: "zma" | "website" | "facebook") {
    setSavingConfig(true);
    setError(null);
    try {
      const labels = {
        zma: "Cấu hình Zalo Mini App (ZMA)",
        website: "Cấu hình Website đặt hàng Online",
        facebook: "Cấu hình Facebook POS",
      };
      const payloadValue = channelConfig[channelKey];
      const res = await fetch(withBranchParam("/api/admin/settings"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          upsert: true,
          group: "MARKETING",
          key: `marketing.${channelKey}`,
          name: labels[channelKey],
          value: JSON.stringify(payloadValue),
          enabled: payloadValue.enabled,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Không thể lưu cấu hình kênh bán");
      }
      setNotice(`Đã lưu ${labels[channelKey]} thành công.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi lưu cấu hình kênh");
    } finally {
      setSavingConfig(false);
    }
  }

  function applyQuickTemplate(tpl: ZnsQuickTemplate) {
    setChannel("ZALO_ZNS");
    setSegment(tpl.segment);
    setName(tpl.name);
    setTemplateContent(tpl.templateContent);
    setCreateOpen(true);
  }

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setLoading(true);
      void loadData()
        .then(() => {
          if (active) setError(null);
        })
        .catch((err) => {
          if (active) setError(err instanceof Error ? err.message : "Lỗi tải dữ liệu");
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    });
    return () => {
      active = false;
    };
  }, [effectiveBranchId, loadData]);

  const activeCampaign = campaigns.find((c) => c.id === selectedId) ?? campaigns[0] ?? null;

  async function handleCreate(sendNow: boolean) {
    setSending(true);
    setError(null);
    try {
      const res = await fetch(withBranchParam("/api/admin/marketing"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          channel,
          segment,
          subject: channel === "EMAIL" ? subject.trim() || name.trim() : null,
          templateContent: templateContent.trim(),
          voucherBatchId: voucherBatchId || null,
          isGlobal: isHqAdmin ? isGlobal : false,
          sendNow,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Không thể tạo chiến dịch");
      }
      const data = (await res.json()) as { campaign: { id: string } };
      setCreateOpen(false);
      setName("");
      setSelectedId(data.campaign.id);
      setNotice(sendNow ? "Đã tạo và gửi chiến dịch thành công!" : "Đã lưu chiến dịch nháp.");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi lưu chiến dịch");
    } finally {
      setSending(false);
    }
  }

  async function handleDispatch(campaignId: string) {
    setSending(true);
    try {
      const res = await fetch(withBranchParam("/api/admin/marketing"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "send", campaignId }),
      });
      if (!res.ok) throw new Error("Gửi chiến dịch thất bại");
      setNotice("Đã hoàn tất gửi tin chiến dịch CSKH.");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi gửi chiến dịch");
    } finally {
      setSending(false);
    }
  }

  return (
    <AppShell
      title="Marketing & Giữ chân CSKH"
      subtitle="Chiến dịch chăm sóc khách hàng đa kênh qua Zalo OA/ZNS, SMS và Email kèm đính kèm mã Voucher tự động."
      right={
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#0066cc] px-4 text-xs font-bold text-white"
        >
          <Plus size={15} /> Tạo chiến dịch
        </button>
      }
    >
      <div className="space-y-4">
        {error && (
          <div className="flex items-center justify-between rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800">
            <span className="flex items-center gap-2">
              <AlertCircle size={15} /> {error}
            </span>
            <button type="button" onClick={() => setError(null)}>
              <X size={14} />
            </button>
          </div>
        )}
        {notice && (
          <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-800">
            <span className="flex items-center gap-2">
              <CheckCircle2 size={15} /> {notice}
            </span>
            <button type="button" onClick={() => setNotice(null)}>
              <X size={14} />
            </button>
          </div>
        )}

        {/* 4-Channel Tabs matching AppShell Bán Online */}
        <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200 bg-white p-1.5 shadow-2xs">
          {[
            { id: "campaigns" as const, label: "Zalo OA / ZNS & Email", icon: MessageSquare },
            { id: "zma" as const, label: "Zalo Mini App (ZMA)", icon: Smartphone },
            { id: "website" as const, label: "Website Đặt hàng Online", icon: Globe },
            { id: "facebook" as const, label: "Facebook POS", icon: Share2 },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => switchTab(tab.id)}
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-bold transition ${
                  active
                    ? "bg-[#0066cc] text-white shadow-2xs"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                <Icon size={14} /> {tab.label}
              </button>
            );
          })}
        </div>

        {activeTab === "campaigns" && (
          <>
            {/* 6 ZNS Scenarios Quick Bar */}
            <div className="rounded-xl border border-blue-200 bg-blue-50/50 p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-bold text-[#0066cc]">
                  6 kịch bản Zalo ZNS tự động chuẩn F&B (bấm để tạo nhanh)
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                {ZNS_QUICK_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => applyQuickTemplate(tpl)}
                    className="rounded-lg border border-blue-200 bg-white px-2.5 py-2 text-left text-[11px] font-bold text-slate-700 transition hover:border-[#0066cc] hover:text-[#0066cc]"
                  >
                    {tpl.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Segment Audience Cards */}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
              {Object.entries(SEGMENT_LABELS).map(([key, label]) => (
                <div key={key} className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
                  <div className="text-[11px] font-semibold text-slate-500">{label}</div>
                  <div className="mt-1 text-xl font-black text-[#0066cc]">
                    {segmentCounts[key] ?? 0}
                  </div>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="space-y-2.5 lg:col-span-5">
            {loading ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-400">
                Đang tải chiến dịch...
              </div>
            ) : campaigns.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-xs text-slate-400">
                Chưa có chiến dịch Marketing nào. Bấm <b>Tạo chiến dịch</b> để bắt đầu.
              </div>
            ) : (
              campaigns.map((c) => (
                <div
                  key={c.id}
                  onClick={() => setSelectedId(c.id)}
                  className={`cursor-pointer rounded-2xl border p-4 transition ${
                    activeCampaign?.id === c.id
                      ? "border-[#0066cc] bg-blue-50/40"
                      : "border-slate-200 bg-white hover:border-slate-300"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-700">
                      {c.channel === "EMAIL" ? <Mail size={12} /> : <MessageSquare size={12} />}
                      {c.channel}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        c.status === "SENT"
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-amber-100 text-amber-800"
                      }`}
                    >
                      {c.status}
                    </span>
                  </div>
                  <div className="mt-2 font-black text-slate-900">{c.name}</div>
                  <div className="mt-1 text-xs text-slate-500">
                    Tệp: {SEGMENT_LABELS[c.segment] ?? c.segment} · Đã gửi{" "}
                    <b>
                      {c.sentCount}/{c.targetCount}
                    </b>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs lg:col-span-7">
            {!activeCampaign ? (
              <div className="py-12 text-center text-xs text-slate-400">
                Chọn một chiến dịch để xem nội dung và nhật ký gửi tin.
              </div>
            ) : (
              <div className="space-y-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                  <div>
                    <h3 className="text-sm font-black text-slate-900">{activeCampaign.name}</h3>
                    <div className="text-slate-500">
                      {activeCampaign.channel} · {SEGMENT_LABELS[activeCampaign.segment] ?? activeCampaign.segment}
                    </div>
                  </div>
                  {activeCampaign.status === "DRAFT" && (
                    <button
                      type="button"
                      disabled={sending}
                      onClick={() => void handleDispatch(activeCampaign.id)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#0066cc] px-3 font-bold text-white"
                    >
                      <Send size={13} /> Gửi chiến dịch ngay
                    </button>
                  )}
                </div>

                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <div className="mb-1 font-bold text-slate-700">Mẫu tin nhắn</div>
                  <p className="text-slate-800">{activeCampaign.templateContent}</p>
                </div>

                <div>
                  <h4 className="mb-2 font-bold text-slate-800">
                    Nhật ký gửi gần nhất ({activeCampaign.logs.length})
                  </h4>
                  {activeCampaign.logs.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-slate-400">
                      Chưa có nhật ký gửi tin.
                    </div>
                  ) : (
                    <div className="max-h-72 space-y-2 overflow-y-auto">
                      {activeCampaign.logs.map((l) => (
                        <div key={l.id} className="rounded-xl border border-slate-200 p-2.5">
                          <div className="flex items-center justify-between font-bold">
                            <span>
                              {l.customerName} ({l.recipient})
                            </span>
                            <span
                              className={`rounded px-2 py-0.5 text-[10px] ${
                                l.status === "FAILED"
                                  ? "bg-rose-100 text-rose-700"
                                  : "bg-emerald-100 text-emerald-800"
                              }`}
                            >
                              {l.status}
                            </span>
                          </div>
                          <div className="mt-1 text-slate-600">{l.renderedBody}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
          </>
        )}

        {activeTab === "zma" && (
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs text-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-sm font-black text-slate-900">Zalo Mini App (ZMA) — Đặt món & Tích điểm tại bàn</h3>
                <p className="text-slate-500">Kết nối Mini App ID và Zalo OA để đồng bộ khách hàng, thẻ thành viên và đơn hàng.</p>
              </div>
              <label className="inline-flex items-center gap-2 font-bold text-slate-800">
                <input
                  type="checkbox"
                  checked={channelConfig.zma.enabled}
                  onChange={(e) =>
                    setChannelConfig((prev) => ({ ...prev, zma: { ...prev.zma, enabled: e.target.checked } }))
                  }
                />
                Kích hoạt kênh ZMA
              </label>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block font-bold text-slate-700">Zalo Mini App ID</label>
                <input
                  value={channelConfig.zma.appId}
                  onChange={(e) =>
                    setChannelConfig((prev) => ({ ...prev, zma: { ...prev.zma, appId: e.target.value } }))
                  }
                  placeholder="VD: 1234567890123456789"
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">Zalo OA ID liên kết</label>
                <input
                  value={channelConfig.zma.oaId}
                  onChange={(e) =>
                    setChannelConfig((prev) => ({ ...prev, zma: { ...prev.zma, oaId: e.target.value } }))
                  }
                  placeholder="VD: oa_fnb_pos"
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">Mã ưu đãi chào mừng ZMA</label>
                <input
                  value={channelConfig.zma.welcomeVoucher}
                  onChange={(e) =>
                    setChannelConfig((prev) => ({
                      ...prev,
                      zma: { ...prev.zma, welcomeVoucher: e.target.value },
                    }))
                  }
                  placeholder="VD: ZMA20K"
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                />
              </div>
            </div>
            <div className="flex items-center justify-between pt-2">
              <Link href="/admin/e-menu" className="font-bold text-[#0066cc] hover:underline">
                Mở trang Cấu hình E-Menu QR &rarr;
              </Link>
              <button
                type="button"
                disabled={savingConfig}
                onClick={() => void saveChannelSetting("zma")}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#0066cc] px-4 font-bold text-white"
              >
                <Save size={14} /> {savingConfig ? "Đang lưu..." : "Lưu cấu hình ZMA"}
              </button>
            </div>
          </div>
        )}

        {activeTab === "website" && (
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs text-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-sm font-black text-slate-900">Website Đặt hàng Online (Storefront)</h3>
                <p className="text-slate-500">Bật trang web menu riêng cho chi nhánh để khách tự đặt mang về / giao tận nơi không mất chiết khấu sàn.</p>
              </div>
              <label className="inline-flex items-center gap-2 font-bold text-slate-800">
                <input
                  type="checkbox"
                  checked={channelConfig.website.enabled}
                  onChange={(e) =>
                    setChannelConfig((prev) => ({
                      ...prev,
                      website: { ...prev.website, enabled: e.target.checked },
                    }))
                  }
                />
                Mở Website đặt hàng
              </label>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block font-bold text-slate-700">Đường dẫn Store Slug (/store/[slug])</label>
                <input
                  value={channelConfig.website.storeSlug}
                  onChange={(e) =>
                    setChannelConfig((prev) => ({
                      ...prev,
                      website: { ...prev.website, storeSlug: e.target.value },
                    }))
                  }
                  placeholder="VD: chi-nhanh-trung-tam"
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">Tên miền riêng (tùy chọn)</label>
                <input
                  value={channelConfig.website.customDomain}
                  onChange={(e) =>
                    setChannelConfig((prev) => ({
                      ...prev,
                      website: { ...prev.website, customDomain: e.target.value },
                    }))
                  }
                  placeholder="VD: order.nhahang.vn"
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                />
              </div>
            </div>
            <label className="flex items-center gap-2 font-semibold text-slate-700">
              <input
                type="checkbox"
                checked={channelConfig.website.autoConfirmOrder}
                onChange={(e) =>
                  setChannelConfig((prev) => ({
                    ...prev,
                    website: { ...prev.website, autoConfirmOrder: e.target.checked },
                  }))
                }
              />
              Tự động xác nhận đơn Website vào màn hình Thu ngân POS & Bếp KDS
            </label>
            <div className="flex items-center justify-between pt-2">
              <Link
                href={channelConfig.website.storeSlug ? `/store/${channelConfig.website.storeSlug}` : "/admin/e-menu"}
                className="font-bold text-[#0066cc] hover:underline"
              >
                Xem thử Storefront / QR E-Menu &rarr;
              </Link>
              <button
                type="button"
                disabled={savingConfig}
                onClick={() => void saveChannelSetting("website")}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#0066cc] px-4 font-bold text-white"
              >
                <Save size={14} /> {savingConfig ? "Đang lưu..." : "Lưu cấu hình Website"}
              </button>
            </div>
          </div>
        )}

        {activeTab === "facebook" && (
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs text-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-sm font-black text-slate-900">Facebook POS — Đồng bộ Fanpage & Inbox chốt đơn</h3>
                <p className="text-slate-500">Kết nối Fanpage Facebook để đồng bộ hội thoại và tạo đơn giao hàng trực tiếp trên POS.</p>
              </div>
              <label className="inline-flex items-center gap-2 font-bold text-slate-800">
                <input
                  type="checkbox"
                  checked={channelConfig.facebook.enabled}
                  onChange={(e) =>
                    setChannelConfig((prev) => ({
                      ...prev,
                      facebook: { ...prev.facebook, enabled: e.target.checked },
                    }))
                  }
                />
                Bật kết nối Fanpage
              </label>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block font-bold text-slate-700">Facebook Page ID</label>
                <input
                  value={channelConfig.facebook.pageId}
                  onChange={(e) =>
                    setChannelConfig((prev) => ({
                      ...prev,
                      facebook: { ...prev.facebook, pageId: e.target.value },
                    }))
                  }
                  placeholder="VD: 1098237489123"
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">Tên Fanpage hiển thị</label>
                <input
                  value={channelConfig.facebook.pageName}
                  onChange={(e) =>
                    setChannelConfig((prev) => ({
                      ...prev,
                      facebook: { ...prev.facebook, pageName: e.target.value },
                    }))
                  }
                  placeholder="VD: Quán Ngon Sài Gòn Official"
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block font-bold text-slate-700">Tin nhắn phản hồi tự động Messenger</label>
              <textarea
                rows={2}
                value={channelConfig.facebook.autoReply}
                onChange={(e) =>
                  setChannelConfig((prev) => ({
                    ...prev,
                    facebook: { ...prev.facebook, autoReply: e.target.value },
                  }))
                }
                className="w-full rounded-lg border border-slate-200 p-2.5 text-sm"
              />
            </div>
            <div className="flex items-center justify-between pt-2">
              <Link href="/admin/orders" className="font-bold text-[#0066cc] hover:underline">
                Mở danh sách Đơn đặt hàng &rarr;
              </Link>
              <button
                type="button"
                disabled={savingConfig}
                onClick={() => void saveChannelSetting("facebook")}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#0066cc] px-4 font-bold text-white"
              >
                <Save size={14} /> {savingConfig ? "Đang lưu..." : "Lưu cấu hình Facebook"}
              </button>
            </div>
          </div>
        )}
      </div>

      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl text-xs">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="flex items-center gap-2 text-sm font-black text-slate-900">
                <Sparkles size={16} className="text-[#0066cc]" /> Tạo chiến dịch Marketing mới
              </h3>
              <button type="button" onClick={() => setCreateOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <div className="mt-3 space-y-3">
              <div>
                <label className="mb-1 block font-bold text-slate-700">Tên chiến dịch</label>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="VD: Chúc mừng sinh nhật tháng 11"
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Kênh gửi</label>
                  <select
                    value={channel}
                    onChange={(e) => setChannel(e.target.value as "ZALO_ZNS" | "SMS" | "EMAIL")}
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-sm"
                  >
                    <option value="ZALO_ZNS">Zalo OA / ZNS</option>
                    <option value="SMS">SMS Brandname</option>
                    <option value="EMAIL">Email</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Tệp khách hàng</label>
                  <select
                    value={segment}
                    onChange={(e) => setSegment(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-sm"
                  >
                    {Object.entries(SEGMENT_LABELS).map(([k, lbl]) => (
                      <option key={k} value={k}>
                        {lbl} ({segmentCounts[k] ?? 0})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {channel === "EMAIL" && (
                <div>
                  <label className="mb-1 block font-bold text-slate-700">Tiêu đề Email</label>
                  <input
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                  />
                </div>
              )}
              <div>
                <label className="mb-1 block font-bold text-slate-700">Đính kèm lô Voucher (tùy chọn)</label>
                <select
                  value={voucherBatchId}
                  onChange={(e) => setVoucherBatchId(e.target.value)}
                  className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-sm"
                >
                  <option value="">-- Không đính kèm voucher --</option>
                  {voucherBatches.map((vb) => (
                    <option key={vb.id} value={vb.id}>
                      [{vb.prefix}] {vb.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">
                  Nội dung tin nhắn (biến hỗ trợ: {"{{customerName}}"}, {"{{voucherCode}}"}, {"{{points}}"})
                </label>
                <textarea
                  rows={3}
                  value={templateContent}
                  onChange={(e) => setTemplateContent(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 p-2.5 text-sm"
                />
              </div>
              {isHqAdmin && (
                <label className="flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 font-semibold">
                  <input
                    type="checkbox"
                    checked={isGlobal}
                    onChange={(e) => setIsGlobal(e.target.checked)}
                  />
                  <span>Gửi trên toàn chuỗi HQ</span>
                </label>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="h-9 rounded-xl border border-slate-200 px-4 font-bold"
                >
                  Hủy
                </button>
                <button
                  type="button"
                  disabled={sending || !name.trim()}
                  onClick={() => void handleCreate(false)}
                  className="h-9 rounded-xl border border-blue-200 bg-blue-50 px-4 font-bold text-[#0066cc]"
                >
                  Lưu nháp
                </button>
                <button
                  type="button"
                  disabled={sending || !name.trim()}
                  onClick={() => void handleCreate(true)}
                  className="h-9 rounded-xl bg-[#0066cc] px-4 font-bold text-white"
                >
                  {sending ? "Đang gửi..." : "Tạo & Gửi ngay"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
