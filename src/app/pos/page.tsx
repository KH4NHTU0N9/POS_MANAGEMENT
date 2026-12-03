"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertCircle, CheckCircle2, ChefHat, ReceiptText, Table2, X } from "lucide-react";
import { PrintBill } from "@/components/PrintBill";
import { toNumber } from "@/lib/format";
import { DEFAULT_LOYALTY_CONFIG } from "@/lib/pos/loyalty";
import { PosTopBar } from "@/components/pos/PosTopBar";
import {
  DEFAULT_POS_PREFS,
  PosMenuDrawerModal,
  type PosDrawerModalKind,
  type PosGeneralPrefs,
} from "@/components/pos/PosMenuDrawerModal";
import { TableFloorPanel } from "@/components/pos/TableFloorPanel";
import { MenuCatalogPanel } from "@/components/pos/MenuCatalogPanel";
import { OrderCartPanel } from "@/components/pos/OrderCartPanel";
import { VariantModifierModal } from "@/components/pos/VariantModifierModal";
import { SplitMergeTransferModal } from "@/components/pos/SplitMergeTransferModal";
import { MultiTenderCheckoutModal } from "@/components/pos/MultiTenderCheckoutModal";
import { ShiftDrawerModal } from "@/components/pos/ShiftDrawerModal";
import { ReservationDrawer } from "@/components/pos/ReservationDrawer";
import { EndOfDayModal } from "@/components/pos/EndOfDayModal";
import { OverridePinModal } from "@/components/pos/OverridePinModal";
import { QrApprovalDrawer } from "@/components/pos/QrApprovalDrawer";
import { OfflineQueueDrawer } from "@/components/pos/OfflineQueueDrawer";
import { PosLoginModal } from "@/components/pos/PosLoginModal";
import { ServiceRequestPopup } from "@/components/pos/ServiceRequestPopup";
import { ShortcutHelpModal } from "@/components/pos/ShortcutHelpModal";
import {
  extractDraftPricingPatchFromOrder,
  usePosWorkspace,
} from "@/components/pos/usePosWorkspace";
import {
  formatQty,
  getOrderLocationLabel,
  isActiveUnpaidOrder,
  orderHasTable,
  WALKIN_CUSTOMER,
  writeOfflineQueue,
} from "@/components/pos/types";

export default function CashierPage() {
  const pos = usePosWorkspace();
  const [drawerModal, setDrawerModal] = useState<PosDrawerModalKind>(null);
  const [prefs, setPrefs] = useState<PosGeneralPrefs>(DEFAULT_POS_PREFS);

  useEffect(() => {
    const id = window.setTimeout(() => {
      try {
        const raw = window.localStorage.getItem("pos_general_prefs");
        if (raw) {
          setPrefs({ ...DEFAULT_POS_PREFS, ...(JSON.parse(raw) as Partial<PosGeneralPrefs>) });
        }
      } catch {
        // ignore storage errors
      }
    }, 0);
    return () => window.clearTimeout(id);
  }, []);

  const updatePrefs = (next: PosGeneralPrefs) => {
    setPrefs(next);
    try {
      window.localStorage.setItem("pos_general_prefs", JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  };

  const totalDraftItems = useMemo(
    () => pos.draftLines.reduce((s, l) => s + l.quantity, 0),
    [pos.draftLines],
  );

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden bg-[#f3f6f9] text-slate-900">
      <PosTopBar
        authUser={pos.authUser}
        branches={pos.branches}
        activeBranchId={pos.effectiveBranchId}
        onSelectBranch={pos.handleSelectBranch}
        drafts={pos.drafts}
        activeDraftId={pos.activeDraft?.id ?? ""}
        activeMode={pos.activeDraft?.mode ?? "DINE_IN"}
        onSelectMode={pos.handleSelectMode}
        onSelectDraft={(id) => {
          pos.setActiveDraftId(id);
          pos.setSelectedLineKey(null);
        }}
        onCloseDraft={pos.closeDraft}
        onAddDraft={pos.addDraft}
        activeShift={pos.activeShift}
        onOpenShiftDrawer={() => pos.setShiftDrawerOpen(true)}
        reservationCount={pos.activeReservationCount}
        reservationAlertCount={pos.reservationAlertCount}
        onOpenReservations={() => pos.setReservationDrawerOpen(true)}
        canViewEndOfDay={pos.canViewEndOfDay}
        onOpenEndOfDay={() => pos.setEndOfDayModalOpen(true)}
        onOpenCustomerDisplay={() => void pos.handleOpenCustomerDisplay()}
        openingDisplay={pos.openingDisplay}
        pendingQrCount={pos.pendingQrOrders.length}
        serviceRequestCount={pos.serviceRequests.length}
        onOpenQrDrawer={() => pos.setQrDrawerOpen(true)}
        syncMode={pos.syncMode}
        offlineQueueCount={pos.offlineQueue.length}
        onOpenOfflineDrawer={() => pos.setOfflineDrawerOpen(true)}
        onOpenShortcutHelp={() => pos.setShortcutHelpOpen(true)}
        onOpenDrawerModal={(kind) => setDrawerModal(kind)}
        onOpenStaffSwitch={() => pos.setStaffSwitchOpen(true)}
        onLogout={() => void pos.handleLogout()}
        loggingOut={pos.loggingOut}
      />

      {/* Toast Notification Banner */}
      {pos.toast && (
        <div
          role={pos.toast.type === "error" ? "alert" : "status"}
          className={`shrink-0 flex items-center justify-between gap-2 px-4 py-2 text-xs font-bold ${
            pos.toast.type === "error"
              ? "bg-rose-600 text-white"
              : pos.toast.type === "success"
                ? "bg-emerald-600 text-white"
                : "bg-slate-800 text-white"
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {pos.toast.type === "error" ? (
              <AlertCircle size={15} className="shrink-0" />
            ) : (
              <CheckCircle2 size={15} className="shrink-0" />
            )}
            <span className="truncate">{pos.toast.text}</span>
          </div>
          <button
            type="button"
            onClick={() => pos.setToast(null)}
            aria-label="Đóng thông báo"
            className="shrink-0 text-white/90 hover:text-white"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* Tablet / Mobile Panel Switcher (< xl) */}
      <div className="grid shrink-0 grid-cols-3 gap-1 border-b border-slate-200 bg-slate-100 p-1.5 xl:hidden">
        <button
          type="button"
          onClick={() => pos.setMobilePanel("TABLES")}
          className={`flex h-9 items-center justify-center gap-1.5 rounded-lg text-xs font-bold transition ${
            pos.mobilePanel === "TABLES"
              ? "bg-[#0066cc] text-white shadow-xs"
              : "bg-white text-slate-700"
          }`}
        >
          <Table2 size={14} />
          <span>Bàn ({pos.tables.length})</span>
        </button>
        <button
          type="button"
          onClick={() => pos.setMobilePanel("MENU")}
          className={`flex h-9 items-center justify-center gap-1.5 rounded-lg text-xs font-bold transition ${
            pos.mobilePanel === "MENU"
              ? "bg-[#0066cc] text-white shadow-xs"
              : "bg-white text-slate-700"
          }`}
        >
          <ChefHat size={14} />
          <span>Thực đơn</span>
        </button>
        <button
          type="button"
          onClick={() => pos.setMobilePanel("CART")}
          className={`flex h-9 items-center justify-center gap-1.5 rounded-lg text-xs font-bold transition ${
            pos.mobilePanel === "CART"
              ? "bg-[#0066cc] text-white shadow-xs"
              : "bg-white text-slate-700"
          }`}
        >
          <ReceiptText size={14} />
          <span>Đơn {totalDraftItems > 0 ? `(+${formatQty(totalDraftItems)})` : ""}</span>
        </button>
      </div>

      {/* Main Responsive 3-Column POS Workspace */}
      <div className="grid min-h-0 flex-1 grid-cols-1 xl:grid-cols-[260px_minmax(0,1fr)_420px]">
        <TableFloorPanel
          tables={pos.tables}
          orders={pos.orders}
          reservations={pos.reservations}
          drafts={pos.drafts}
          activeDraft={pos.activeDraft}
          loadingData={pos.loadingData}
          visible={pos.mobilePanel === "TABLES"}
          autoOpenMenu={prefs.autoOpenMenuOnTable}
          onToggleAutoOpenMenu={(nextVal) =>
            updatePrefs({ ...prefs, autoOpenMenuOnTable: nextVal })
          }
          onSelectTable={(tid) => pos.handleSelectTable(tid, prefs.autoOpenMenuOnTable)}
          onRefresh={() => void pos.loadData()}
          onOpenSplitMergeTransfer={() => pos.setSmtModalOpen(true)}
        />

        <MenuCatalogPanel
          products={pos.products}
          draftLines={pos.draftLines}
          searchQuery={pos.searchQuery}
          onSearchQueryChange={pos.setSearchQuery}
          searchInputRef={pos.searchInputRef}
          loadingData={pos.loadingData}
          visible={pos.mobilePanel === "MENU"}
          canManage86={pos.canManage86}
          toggling86Id={pos.toggling86Id}
          menuViewMode={prefs.menuViewMode}
          menuFontSize={prefs.menuFontSize}
          hideSearch={prefs.hideMenuSearch}
          onChangeMenuViewMode={(mode) => updatePrefs({ ...prefs, menuViewMode: mode })}
          onToggleHideSearch={() =>
            updatePrefs({ ...prefs, hideMenuSearch: !prefs.hideMenuSearch })
          }
          onProductClick={pos.handleProductClick}
          onSkuEnterAdd={pos.handleSkuEnterAdd}
          onToggleVariant86={(variant, name) => void pos.handleToggleVariant86(variant, name)}
        />

        <OrderCartPanel
          activeDraft={pos.activeDraft}
          activeTable={pos.activeTable}
          activeOrder={pos.activeOrder}
          tableOrders={pos.tableOrders}
          activeCustomer={pos.activeCustomer}
          customerList={pos.customerList}
          draftLines={pos.draftLines}
          pricingPreview={pos.pricingPreview}
          activePromotions={pos.activePromotions}
          voidReasons={pos.voidReasons}
          quickNotes={pos.quickNotes}
          selectedLineKey={pos.selectedLineKey}
          visible={pos.mobilePanel === "CART"}
          submittingOrder={pos.submittingOrder}
          recalculatingPricing={pos.recalculatingPricing}
          firingItemId={pos.firingItemId}
          voidingItemId={pos.voidingItemId}
          timerBusyItemId={pos.timerBusyItemId}
          liveNowMs={pos.liveNowMs}
          customerSearchInputRef={pos.customerSearchInputRef}
          discountInputRef={pos.discountInputRef}
          branchId={pos.effectiveBranchId}
          onCustomerCreated={(cust) => pos.setCustomerList((prev) => [cust, ...prev])}
          onSelectLineKey={pos.setSelectedLineKey}
          onSelectOrderOnTable={pos.handleSelectOrderOnTable}
          onUpdateDraft={pos.updateDraft}
          onUpdateLine={pos.updateLine}
          onRemoveLine={pos.removeLine}
          onRepeatLine={pos.handleRepeatLine}
          onClearDraftCart={() => {
            pos.updateDraft({ lines: {}, note: "", discountValue: 0, surcharge: 0, promoCode: "" });
            pos.setSelectedLineKey(null);
            pos.showToast("info", "Đã xóa các món nháp.");
          }}
          onApplyPricingToOrder={(ov) => void pos.handleApplyPricingToOrder(ov)}
          onSendToKitchen={() => void pos.sendToKitchen()}
          onOpenCheckout={() => void pos.openCheckout()}
          onOpenPreBill={() => {
            if (!pos.activeOrder) return;
            if (pos.draftLines.length > 0) {
              pos.showToast("error", "Vui lòng bấm Báo bếp trước khi in phiếu tạm tính.");
              return;
            }
            pos.setPrintMeta({
              orderId: pos.activeOrder.id,
              mode: "BILL",
              printType: "PRE_BILL",
              hasUnsavedDraftChanges: false,
            });
          }}
          onOpenKitchenDocket={() => {
            if (!pos.activeOrder) return;
            pos.setPrintMeta({ orderId: pos.activeOrder.id, mode: "KITCHEN_DOCKET" });
          }}
          onOpenSplitMergeTransfer={() => pos.setSmtModalOpen(true)}
          onCancelOrder={() => void pos.handleCancelOrder()}
          onFireItem={(item, holdState, fireCourse) =>
            void pos.handleFireItem(item, holdState, fireCourse)
          }
          onVoidItem={(item, reason, note) => pos.handleVoidItem(item, reason, note)}
          onTimerAction={(item, action) => void pos.handleTimerAction(item, action)}
        />
      </div>

      {/* Modals & Drawers */}
      <PosLoginModal
        open={pos.authRequired || pos.staffSwitchOpen}
        canDismiss={!pos.authRequired && Boolean(pos.authUser)}
        branches={pos.branches}
        defaultBranchId={pos.effectiveBranchId}
        onClose={() => pos.setStaffSwitchOpen(false)}
        onLoginSuccess={pos.handleStaffLoginSuccess}
      />

      {pos.customizingProduct && (
        <VariantModifierModal
          key={pos.customizingProduct.id}
          product={pos.customizingProduct}
          quickNotes={pos.quickNotes}
          onClose={() => pos.setCustomizingProduct(null)}
          onConfirm={(params) => {
            pos.addLineToCart(params);
            pos.setCustomizingProduct(null);
          }}
        />
      )}

      {pos.smtModalOpen && (
        <SplitMergeTransferModal
          open
          activeOrder={pos.activeOrder}
          orders={pos.orders}
          tables={pos.tables}
          onClose={() => pos.setSmtModalOpen(false)}
          onPrintTransferSlip={({ fromTableName, toTableName, orderId }) => {
            const targetOrderId = orderId || pos.activeOrder?.id;
            if (!targetOrderId) return;
            pos.setPrintMeta({
              orderId: targetOrderId,
              mode: "TABLE_TRANSFER",
              fromTableName,
              toTableName,
            });
          }}
          onSuccess={async (msg, focusTableId, focusOrderId) => {
            pos.showToast("success", msg);
            await pos.loadData();
            if (focusTableId) {
              pos.updateDraft({
                mode: "DINE_IN",
                tableId: focusTableId,
                linkedOrderId: focusOrderId ?? null,
                discountValue: 0,
                surcharge: 0,
                promoCode: "",
              });
            }
          }}
        />
      )}

      {pos.checkoutOrder && (
        <MultiTenderCheckoutModal
          key={`${pos.checkoutOrder.id}-${pos.checkoutOrder.version ?? 0}`}
          order={pos.checkoutOrder}
          draft={pos.activeDraft}
          pricingPreview={pos.checkoutPricingPreview}
          customerList={pos.customerList}
          selectedCustomerId={pos.activeDraft?.customerId ?? WALKIN_CUSTOMER.id}
          branchId={pos.effectiveBranchId}
          branchName={pos.branchName}
          loyaltyConfig={DEFAULT_LOYALTY_CONFIG}
          onSelectCustomerId={(cid) => pos.updateDraft({ customerId: cid })}
          onClose={() => pos.setCheckoutOrderId(null)}
          onOpenPreBill={(oid) =>
            pos.setPrintMeta({
              orderId: oid,
              mode: "BILL",
              printType: pos.checkoutOrder?.paymentStatus === "PAID" ? "RECEIPT" : "PRE_BILL",
              hasUnsavedDraftChanges: pos.draftLines.length > 0,
            })
          }
          onRequestOverride={(req) => pos.setOverrideRequest(req)}
          onCheckoutSuccess={({ order: updated, paidAmount, changeAmount, isDebt }) => {
            if (updated.paymentStatus === "PAID") {
              pos.markDisplayPaidCooldown();
            }
            pos.setOrders((cur) => {
              const nextOrders = cur.map((o) => (o.id === updated.id ? updated : o));
              if (updated.paymentStatus === "PAID") {
                const releasedIds = new Set<string>();
                if (updated.tableId) releasedIds.add(updated.tableId);
                for (const lt of updated.linkedTables ?? []) {
                  releasedIds.add(lt.id);
                }
                const toFree = new Set<string>();
                for (const tid of releasedIds) {
                  const stillHasActive = nextOrders.some(
                    (o) => orderHasTable(o, tid) && o.id !== updated.id && isActiveUnpaidOrder(o),
                  );
                  if (!stillHasActive) toFree.add(tid);
                }
                if (toFree.size > 0) {
                  pos.setTables((tPrev) =>
                    tPrev.map((t) => (toFree.has(t.id) ? { ...t, status: "AVAILABLE" } : t)),
                  );
                }
              }
              return nextOrders;
            });
            pos.updateDraft(extractDraftPricingPatchFromOrder(null));
            pos.setCheckoutOrderId(null);
            pos.setPrintMeta({
              orderId: updated.id,
              mode: "BILL",
              printType: "RECEIPT",
              paidAmount,
              changeAmount,
              subtotal: updated.pricing?.subtotal,
              promotionDiscount: updated.pricing?.promotionDiscount,
              pointsDiscount: updated.pointsDiscount,
              discount:
                toNumber(updated.pricing?.orderDiscountAmount, 0) +
                toNumber(updated.pricing?.lineDiscountTotal, 0),
              serviceCharge: updated.pricing?.serviceChargeAmount,
              surcharge: updated.pricing?.surcharge,
              tax: updated.pricing?.taxTotal ?? updated.pricing?.totalTax,
              taxInclusive: updated.pricing?.taxInclusive,
            });
            pos.showToast(
              "success",
              isDebt
                ? `Đã hoàn tất & ghi công nợ đơn #${updated.id.slice(0, 8).toUpperCase()}.`
                : `Thanh toán thành công đơn #${updated.id.slice(0, 8).toUpperCase()}!`,
            );
            void pos.loadData();
          }}
          onVietQrPaid={async () => {
            pos.markDisplayPaidCooldown();
            await pos.loadData();
            pos.showToast("success", "Đã nhận thanh toán VietQR tự động!");
          }}
        />
      )}

      {pos.shiftDrawerOpen && (
        <ShiftDrawerModal
          open
          branchId={pos.effectiveBranchId}
          onClose={() => pos.setShiftDrawerOpen(false)}
          onShiftChanged={(nextShift) => pos.setActiveShift(nextShift)}
          onRequestOverride={(req) => pos.setOverrideRequest(req)}
        />
      )}

      <ReservationDrawer
        open={pos.reservationDrawerOpen}
        branchId={pos.effectiveBranchId}
        tables={pos.tables}
        orders={pos.orders}
        onClose={() => pos.setReservationDrawerOpen(false)}
        onReservationsChanged={() => void pos.loadData()}
        onSeated={async ({ order, tableId, reservation }) => {
          pos.showToast(
            "success",
            `Đã nhận bàn cho khách ${reservation.customerName} (${reservation.code})!`,
          );
          await pos.loadData();
          pos.updateDraft({
            mode: "DINE_IN",
            tableId,
            ...extractDraftPricingPatchFromOrder(order),
          });
          pos.setSelectedLineKey(null);
        }}
      />

      <EndOfDayModal
        open={pos.endOfDayModalOpen}
        branchId={pos.effectiveBranchId}
        onClose={() => pos.setEndOfDayModalOpen(false)}
      />

      <QrApprovalDrawer
        open={pos.qrDrawerOpen}
        pendingQrOrders={pos.pendingQrOrders}
        serviceRequests={pos.serviceRequests}
        onClose={() => pos.setQrDrawerOpen(false)}
        onApprovedOrRejected={async (msg) => {
          pos.showToast("success", msg);
          await pos.loadData();
        }}
        onJumpToTable={pos.handleSelectTable}
        onDismissServiceRequest={(id) =>
          pos.setServiceRequests((prev) => prev.filter((r) => r.id !== id))
        }
      />

      <OfflineQueueDrawer
        open={pos.offlineDrawerOpen}
        syncMode={pos.syncMode}
        queue={pos.offlineQueue}
        syncing={pos.syncingQueue}
        onClose={() => pos.setOfflineDrawerOpen(false)}
        onToggleSyncMode={() => {
          if (pos.syncMode === "online") {
            pos.setSyncMode("offline");
            pos.showToast("info", "Đã chuyển sang chế độ Offline.");
          } else {
            pos.setSyncMode("online");
            void pos.syncOfflineEntries();
            void pos.loadData();
          }
        }}
        onRetrySingle={(id) => void pos.syncOfflineEntries([id])}
        onRetryAll={() => void pos.syncOfflineEntries()}
        onDeleteItem={(id) => {
          const next = pos.offlineQueue.filter((q) => q.queuedId !== id);
          writeOfflineQueue(next);
          pos.setOfflineQueue(next);
        }}
      />

      <OverridePinModal
        key={
          pos.overrideRequest
            ? `${pos.overrideRequest.action}-${pos.overrideRequest.resourceId}`
            : "none"
        }
        request={pos.overrideRequest}
        onClose={() => pos.setOverrideRequest(null)}
      />

      {pos.printMeta && pos.printOrder && (
        <PrintBill
          orderId={pos.printOrder.id}
          mode={pos.printMeta.mode ?? "BILL"}
          printType={pos.printMeta.printType}
          branchName={pos.branchName}
          cashierName={
            pos.authUser?.name || pos.authUser?.phone || pos.authUser?.email || undefined
          }
          customerName={pos.printOrder.customer?.name}
          tableName={getOrderLocationLabel(pos.printOrder, pos.activeDraft?.mode)}
          orderVersion={pos.printOrder.version}
          hasUnsavedDraftChanges={
            pos.printMeta.hasUnsavedDraftChanges ?? pos.draftLines.length > 0
          }
          voidReasonLabel={pos.printMeta.voidReasonLabel}
          fromTableName={pos.printMeta.fromTableName}
          toTableName={pos.printMeta.toTableName}
          enableAuditLog={
            pos.printMeta.mode !== "KITCHEN_VOID" &&
            pos.printMeta.mode !== "KITCHEN_DOCKET" &&
            pos.printMeta.mode !== "TABLE_TRANSFER"
          }
          items={
            pos.printMeta.customItems ??
            (pos.printOrder.items ?? [])
              .filter((i) => i.status !== "CANCELLED")
              .map((item) => ({
                name:
                  (item.variant?.product?.name ?? "Món") +
                  (item.variant?.name ? ` (${item.variant.name})` : ""),
                quantity: item.quantity,
                price: toNumber(item.unitPrice ?? item.variant?.price, 0),
                note:
                  [
                    item.itemModifiers?.length
                      ? item.itemModifiers.map((m) => m.nameSnapshot).join(", ")
                      : "",
                    item.note ?? "",
                  ]
                    .filter(Boolean)
                    .join(" | ") || null,
                course: item.course,
                holdState: item.holdState,
                seatLabel: item.seatLabel,
                station: item.variant?.product?.kitchenStation,
              }))
          }
          totalAmount={toNumber(pos.printOrder.totalAmount, 0)}
          subtotal={pos.printMeta.subtotal ?? pos.printOrder.pricing?.subtotal}
          promotionDiscount={
            pos.printMeta.promotionDiscount ?? pos.printOrder.pricing?.promotionDiscount
          }
          pointsDiscount={pos.printMeta.pointsDiscount ?? pos.printOrder.pointsDiscount}
          discount={
            pos.printMeta.discount ??
            (pos.printOrder.pricing
              ? toNumber(pos.printOrder.pricing.orderDiscountAmount, 0) +
                toNumber(pos.printOrder.pricing.lineDiscountTotal, 0)
              : undefined)
          }
          serviceCharge={
            pos.printMeta.serviceCharge ?? pos.printOrder.pricing?.serviceChargeAmount
          }
          surcharge={pos.printMeta.surcharge ?? pos.printOrder.pricing?.surcharge}
          tax={
            pos.printMeta.tax ??
            pos.printOrder.pricing?.taxTotal ??
            pos.printOrder.pricing?.totalTax
          }
          taxInclusive={pos.printMeta.taxInclusive ?? pos.printOrder.pricing?.taxInclusive}
          paidAmount={pos.printMeta.paidAmount}
          changeAmount={pos.printMeta.changeAmount}
          paymentStatus={pos.printOrder.paymentStatus}
          createdAt={pos.printOrder.createdAt}
          onOverrideRequired={(retryWithToken) => {
            pos.setOverrideRequest({
              action: "REPRINT_OVERRIDE",
              resourceType: "Order",
              resourceId: pos.printOrder!.id,
              title: "Phê duyệt vượt giới hạn in phiếu",
              description:
                "Đã vượt quá số lần in tạm tính / in lại cho phép. Cần Quản lý phê duyệt.",
              defaultReason: "In lại phiếu theo yêu cầu khách",
              branchId: pos.effectiveBranchId,
              onApproved: async (token) => {
                await retryWithToken(token);
              },
            });
          }}
          onClose={() => pos.setPrintMeta(null)}
        />
      )}
      <ShortcutHelpModal
        open={pos.shortcutHelpOpen}
        onClose={() => pos.setShortcutHelpOpen(false)}
      />

      <PosMenuDrawerModal
        modal={drawerModal}
        branchId={pos.effectiveBranchId}
        activeShift={pos.activeShift}
        orders={pos.orders}
        products={pos.products}
        prefs={prefs}
        onUpdatePrefs={updatePrefs}
        onClose={() => setDrawerModal(null)}
        onSuccessToast={(msg) => pos.showToast("success", msg)}
        onErrorToast={(msg) => pos.showToast("error", msg)}
        onRefreshPos={() => pos.loadData()}
      />

      {!pos.authRequired && (
        <ServiceRequestPopup
          requests={pos.serviceRequests}
          onAcknowledge={pos.acknowledgeServiceRequest}
          onAcknowledgeAll={pos.acknowledgeAllServiceRequests}
          onOpenTable={(req) => pos.handleOpenTableFromRequest(req, false)}
          onOpenTableAndCheckout={(req) => pos.handleOpenTableFromRequest(req, true)}
        />
      )}
    </div>
  );
}
