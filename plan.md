# Kế hoạch nâng cấp UI/UX & Hoàn thiện Chức năng — POS_MANAGEMENT (KiotViet FnB Parity + Pro Suite)

## 1. Mục tiêu & Bối cảnh

Dựa trên khảo sát thực tế ứng dụng **KiotViet FnB** (`https://fnb.kiotviet.vn`), ma trận **15 nhóm tính năng gói chuyên nghiệp** và rà soát toàn bộ mã nguồn hiện có tại `POS_MANAGEMENT` (Next.js 16 + Prisma 7 + PostgreSQL 16 + Socket.IO), hệ thống hiện tại đã có nền tảng nghiệp vụ cốt lõi rất vững (POS multi-tab, KDS 2 chế độ, Customer Display, QR Ordering tại bàn, BOM đệ quy/Combo, FEFO, Công nợ NCC, Double-entry Kế toán TT200, Kiểm toán chống gian lận, Blind Shift).

Kế hoạch này nâng cấp toàn diện **UI/UX** và bổ sung các **phân hệ chức năng còn thiếu** để đạt độ phủ đầy đủ cả về vận hành tại quầy, quản trị chuỗi, nhân sự/lương, CSKH/Marketing, bán online/delivery, hóa đơn điện tử và phân tích/dự báo.

---

## 2. Ma trận Hiện trạng vs Khoảng trống (Gap Matrix)

| Nhóm tính năng | Đã có trong `POS_MANAGEMENT` | Còn thiếu / Cần nâng cấp |
|---|---|---|
| **1. Điều hướng & UI Shell** | `AppShell.tsx` với 22 link phẳng cuộn ngang; `PosTopBar` | Gom 8 nhóm dropdown kiểu KiotViet; POS Launcher (`Thu ngân / Lễ tân / Bếp / Phục vụ`); Hộp thư thông báo realtime; Sidebar filter chuẩn + Expandable detail drawer |
| **2. Bán hàng & Phòng/Bàn** | `/pos` 3 cột, multi-tab, chuyển/gộp/tách/ghép bàn, đặt bàn + cọc + pre-order, QuickNotes | Phím tắt bàn phím chuẩn (`F1, F3, F4, F9, F10`); màn hình riêng `/waiter` tối ưu cho nhân viên phục vụ (mobile-first) |
| **3. Hàng hóa, Bar/Bếp & Dịch vụ** | Size/Modifier/BOM/Combo, KDS 2 chế độ, 86'ing, tách phiếu bếp HOT/COLD/BAR | **Hàng dịch vụ tính giờ** (Bida/Karaoke/VIP room/block giờ); **In bếp đa thiết bị** (PC + Mobile qua Print Bridge ESC/POS + Browser print) |
| **4. Kho hàng & NCC** | Tồn kho FEFO, Nhập/Trả nhập, Kiểm kho, Chuyển kho 2 bước, Xuất hủy, NCC & Nợ 331 | Tách **Xuất dùng nội bộ (`INTERNAL_USE`)**; **Cảnh báo tồn kho & Dự báo tiêu thụ nguyên liệu**; Import/Export **Excel `.xlsx`** |
| **5. Thu/Chi, Hóa đơn & Thanh toán** | Multi-tender, VietQR động EMVCo, VAT 8%/10% Inclusive/Exclusive, Phí DV, Sổ quỹ, TT200 | **Tính tiền dịch vụ theo giờ**; **Chuông thông báo yêu cầu thanh toán**; **Hóa đơn điện tử (E-Invoice)**; trang **Trả hàng (`/admin/returns`)** tách riêng |
| **6. Khách hàng & Khuyến mại** | Hạng (`Thường/Bạc/Vàng/VIP`), tích/đổi điểm, công nợ, mã KM đơn lẻ | **Phát hành Voucher/Coupon hàng loạt**; **Nhắc nợ & Cảnh báo hạn mức công nợ**; Import/Export Excel khách hàng |
| **7. Đặt hàng Online & Đối tác giao hàng** | QR Ordering tại bàn (`/order/[qrToken]`), kênh `DELIVERY` cơ bản | **Website Đặt hàng & Thực đơn điện tử công khai (`/store/[branchSlug]`)**; **Quản lý Đối tác giao hàng**; **Connector ShopeeFood / GrabFood** |
| **8. Nhân sự, Chấm công & Lương** | CRUD nhân viên 5 vai trò, PIN/Mật khẩu, mở khóa tài khoản, ca bán thu ngân | **Lịch làm việc theo tuần/ca**; **Chấm công QR/Vân tay + OT + đi muộn/về sớm + nửa ngày**; **Hoa hồng dịch vụ/bán hàng**; **Bảng tính lương tự động** |
| **9. Phân quyền & Bảo mật** | RBAC DB (`UserRole`, `Permission`), Manager PIN Override, AuditLog chống gian lận | **Bảo mật 2 lớp (2FA TOTP)** cho Admin/Manager; **UI Ma trận phân quyền** chỉnh trực tiếp từng quyền theo vai trò |
| **10. Báo cáo, Phân tích, Dự báo & Marketing** | Dashboard KPI, Cuối ngày 4 tab, Lợi nhuận món, Tài chính P&L | **Dashboard nâng cao** (Top 10 món, hủy món, nhân viên trong ca, phủ bàn); **Menu Engineering + RFM + Hiệu quả bàn**; **Dự báo doanh thu/tiêu thụ**; **Marketing SMS/Zalo ZNS/Email** |

---

## 3. Kế hoạch Nâng cấp UI/UX (Design System & Luồng thao tác)

### 3.1. Tái cấu trúc `AppShell` (`src/components/AppShell.tsx`)
- Thay thanh 22 nút cuộn ngang bằng **8 mục cấp 1 gọn gàng**:
  1. `Tổng quan` (`/admin`)
  2. `Thực đơn` (dropdown: Hàng hóa & Thực đơn `/admin/menu`, Ghi chú món `/admin/menu?section=quick-notes`, Bảng giá `/admin/menu?tab=pricing`)
  3. `Kho hàng` (dropdown: Tồn kho FEFO `/admin/inventory`, Kiểm kho `/admin/stocktakes`, Nhập hàng `/admin/purchases`, Trả hàng nhập `/admin/purchase-returns`, Chuyển kho `/admin/transfers`, Xuất dùng nội bộ `/admin/internal-use`, Nhà cung cấp `/admin/suppliers`)
  4. `Phòng/Bàn` (dropdown: Danh sách phòng/bàn & QR `/admin/tables`, Đặt bàn Lễ tân `/admin/reservations`)
  5. `Đơn hàng` (dropdown: Hóa đơn `/admin/invoices`, Trả hàng `/admin/returns`, Hóa đơn điện tử `/admin/e-invoices`, Đối tác giao hàng `/admin/delivery-partners`)
  6. `Khách hàng` (dropdown: Khách hàng & Công nợ `/admin/customers`, Khuyến mại & Voucher `/admin/promotions`, Marketing & CSKH `/admin/marketing`)
  7. `Nhân viên` (dropdown: Danh sách & Phân quyền `/admin/staff`, Lịch làm việc `/admin/staff/schedule`, Chấm công `/admin/staff/attendance`, Hoa hồng `/admin/staff/commissions`, Bảng lương `/admin/staff/payroll`)
  8. `Khác` (dropdown: Sổ quỹ `/admin/cashflow`, Báo cáo & Phân tích `/admin/reports`, Dự báo & Cảnh báo `/admin/forecasts`, Website đặt hàng `/store`, Kiểm toán `/admin/audit`, Chi nhánh `/admin/branches`, Thiết lập `/admin/settings`)
- **Thanh tiện ích góc phải**:
  - Bộ chọn Chi nhánh / Toàn chuỗi HQ.
  - **POS Launcher dropdown**: mở nhanh `/pos` (Thu ngân), `/waiter` (Phục vụ), `/kds` (Nhà bếp), `/display` (Màn hình phụ).
  - **Hộp thư thông báo realtime** (bell icon + badge): gom thông báo QR order mới, yêu cầu thanh toán, đơn đặt bàn sắp đến, tồn kho dưới ngưỡng, lô sắp hết hạn, công nợ quá hạn.
  - **Menu Tài khoản**: hồ sơ cá nhân, bảo mật **2FA TOTP**, đổi mật khẩu/PIN, đăng xuất.
- *Lưu ý tương thích*: Giữ nguyên toàn bộ route URL `/admin/*` hiện có để đảm bảo không vỡ link cũ và bộ kiểm thử `npm run test:kiot-parity`.

### 3.2. Chuẩn hóa Workspace Danh sách kiểu KiotViet (`src/components/admin/KiotWorkspaceLayout.tsx`)
- Tạo bộ component dùng chung cho các trang quản lý dữ liệu:
  - **Filter Sidebar bên trái** (thu gọn/mở rộng trên desktop, drawer trên mobile): nhóm filter theo trạng thái, khoảng thời gian, danh mục/nhóm, chi nhánh, mức giá/nợ.
  - **Action Toolbar trên phải**: nút Tạo mới, Import Excel (`.xlsx`), Xuất Excel/CSV, Chọn cột hiển thị (Column Picker lưu `localStorage`).
  - **Master-Detail Pattern**: click vào 1 dòng mở bảng chi tiết mở rộng hoặc slide-over drawer (xem lịch sử giao dịch, chứng từ liên quan, nút thao tác nhanh mà không rời trang).

### 3.3. Nâng cấp Dashboard Tổng quan (`src/app/admin/page.tsx`)
- Bố cục lại theo cấu trúc KiotViet FnB + thẻ phân tích nhanh:
  - Hàng 1: **KPI Vận hành hôm nay** (Doanh thu thuần/VAT, Giảm giá & Trả hàng, Số đơn & Trung bình đơn, Tỷ lệ phủ bàn & Khách đang phục vụ realtime).
  - Hàng 2: **Biểu đồ Doanh thu / Lượng khách** (`Theo giờ / Theo ngày / Theo thứ`) + **Cơ cấu kênh bán & Phương thức thanh toán**.
  - Hàng 3: **Hiệu quả thực đơn (Top 10 món bán chạy & biên lợi nhuận)** + **Tình trạng hủy món** (Hủy sau báo bếp / sau tạm tính / kiểm đồ).
  - Hàng 4: **Theo dõi nhân viên trong ca** (đang chấm công, đi muộn, tổng giờ) + **Cảnh báo thông minh** (tồn kho sắp hết, lô FEFO sắp hết hạn, công nợ đến hạn) + **Hoạt động gần đây**.

### 3.4. Nâng cấp POS Thu ngân (`/pos`) & Tách app Phục vụ (`/waiter`)
- **`/pos` (`src/app/pos/page.tsx`, `src/components/pos/*`)**:
  - Bổ sung **bảng phím tắt chuẩn** (`F1` Đặt bàn, `F2` Đổi chế độ Tại bàn/Mang đi/Giao hàng, `F3` Tìm món, `F4` Tìm khách, `F9` Thanh toán, `F10` Báo bếp, `?` Bảng phím tắt).
  - Bổ sung card & điều khiển **Dịch vụ tính giờ** ngay trên danh sách bàn và dòng giỏ hàng (đồng hồ chạy giây realtime, nút Bắt đầu / Tạm dừng / Chốt giờ).
  - Bổ sung **Chuông yêu cầu thanh toán & gọi phục vụ** dạng popup nổi bật kèm âm thanh Web Audio lặp nhẹ cho đến khi thu ngân xác nhận đã tiếp nhận.
  - Bổ sung nút chuyển nhanh sang `Lễ tân (/admin/reservations)`, `Nhà bếp (/kds)`, `Phục vụ (/waiter)`.
- **`/waiter` (Mới — Mobile-first cho nhân viên chạy bàn)**:
  - Giao diện 1 tay cho điện thoại/tablet: Sơ đồ bàn theo khu vực (màu sắc trực quan trống/có khách/chờ món/yêu cầu thanh toán), chọn món nhanh, QuickNotes/Topping, nút **Gửi bếp**, tab **Món sẵn sàng (`READY`)** để bưng ra bàn (bấm xác nhận `SERVED`), nút **Báo thu ngân tính tiền**, và không chứa thao tác thu tiền/đóng ca nhạy cảm.

---

## 4. Kế hoạch Triển khai Theo Phase (Dependencies First)

### Phase 1: Schema, Bảo mật 2FA, Phân quyền UI & Excel Engine
1. **Database Migration (`prisma/schema.prisma` + `prisma/migrations/0005_enterprise_upgrade`)**:
   - `Product`: thêm `productType` (`STANDARD | COMBO | TIMED_SERVICE`), `billingUnitMinutes`, `hourlyRate`, `minChargeMinutes`, `roundingMinutes`.
   - `OrderItem`: thêm `startedAt`, `endedAt`, `pausedAt`, `pausedSeconds`, `isTimedService`.
   - `InventoryDocument` / `DocumentType`: bổ sung `INTERNAL_USE`.
   - `Customer`: thêm `email`, `birthday`, `address`, `taxCode`, `customerType` (`INDIVIDUAL | COMPANY`), `creditLimit`, `debtDueDate`.
   - `DeliveryPartner` & `Order`: quản lý đối tác giao hàng (`code`, `name`, `commissionRate`, `debt`, `webhookSecret`), thêm `deliveryPartnerId`, `externalOrderCode`, `deliveryFee`, `commissionAmount` trên `Order`.
   - `VoucherBatch` & `VoucherCode`: phát hành mã coupon/voucher dùng 1 lần/nhiều lần, trạng thái sử dụng, liên kết `Order`.
   - `User`: thêm `twoFactorEnabled`, `twoFactorSecretEnc`, `twoFactorBackupCodesHash`, `baseSalary`, `salaryType` (`HOURLY | SHIFT | DAILY | MONTHLY`), `attendanceCode`, `department`, `jobTitle`.
   - HR Models: `WorkShiftTemplate`, `WorkSchedule`, `AttendanceLog` (check-in/out, method `QR | PIN | MANUAL | DEVICE`, `lateMinutes`, `earlyLeaveMinutes`, `overtimeMinutes`, `workUnits` `0.5 | 1.0`), `CommissionRule`, `Paysheet`, `Payslip`.
   - E-Invoice & Marketing & Forecasts: `EInvoiceRecord` (`DRAFT | ISSUED | CANCELLED | ERROR`, `provider`, `invoiceNo`, `serial`, `lookupCode`), `MarketingCampaign`, `MarketingDeliveryLog`.
2. **Bảo mật 2FA TOTP & Ma trận Phân quyền**:
   - `src/lib/auth/totp.ts`: sinh secret Base32, URI QR cho Google Authenticator/Authy, verify TOTP (`±1` window), mã hóa secret bằng key từ `AUTH_SECRET`, backup codes băm bcrypt/sha256.
   - `src/app/api/auth/2fa/*` & cập nhật `src/app/api/auth/admin/login/route.ts` yêu cầu bước xác thực 2FA khi tài khoản đã bật 2FA.
   - `src/app/admin/staff/roles/page.tsx` + `src/app/api/admin/roles/route.ts`: UI ma trận `UserRole × Permission` cho phép HQ Admin tinh chỉnh quyền trực tiếp.
3. **Import / Export Excel (`.xlsx`)**:
   - Bổ sung thư viện `xlsx` (hoặc `exceljs`) và helper dùng chung `src/lib/excel.ts` + component `ImportExcelModal.tsx` (tải file mẫu, preview/validate dòng lỗi trước khi commit) cho: Thực đơn/Món, Khách hàng, Nhà cung cấp, Bàn, Lịch làm việc.

---

### Phase 2: Dịch vụ tính giờ, Phục vụ `/waiter`, In bếp đa thiết bị & Nghiệp vụ Kho/Trả hàng
1. **Hàng dịch vụ tính giờ (`Time-based Service`)**:
   - `src/lib/pos/timed-service.ts` + cập nhật `src/lib/pos/pricing.ts`: tính tiền theo block phút (làm tròn lên theo `billingUnitMinutes`, áp dụng `minChargeMinutes`, trừ thời gian tạm dừng).
   - `src/app/api/pos/order-items/[itemId]/timer/route.ts`: action `START | PAUSE | RESUME | STOP` đồng bộ realtime qua Socket.IO (`branch:{id}:pos`).
   - Cập nhật `OrderCartPanel.tsx` & `TableFloorPanel.tsx`: hiển thị đồng hồ chạy trực tiếp, tự tính tổng tạm tính khi thanh toán.
2. **Ứng dụng cho Nhân viên phục vụ (`/waiter`)**:
   - `src/app/waiter/page.tsx` + `src/components/waiter/*`: tối ưu thao tác chạm trên điện thoại, filter bàn, gọi món, ghi chú, gửi bếp, theo dõi trạng thái món `READY` để bưng món, bấm nút gửi thông báo yêu cầu thanh toán (`REQUEST_BILL_*`).
   - Hỗ trợ chuông báo yêu cầu thanh toán ở cả `/pos` và `/admin` header (`BellRing` + Web Audio chime + modal xác nhận).
3. **In bếp từ Máy tính & Điện thoại (`Print Bridge`)**:
   - `src/lib/print/escpos.ts` + `src/components/PrintBill.tsx` + `src/app/admin/settings/printers/page.tsx`:
     - Cấu hình máy in theo trạm (`HOT`, `COLD`, `BAR`, `CASHIER`).
     - Hỗ trợ 2 chế độ: **Browser Print** (mọi thiết bị PC/iPad/điện thoại) và **Network Thermal ESC/POS Print Bridge** (gửi lệnh in qua local print relay HTTP/WebSocket tới máy in LAN IP:9100 để điện thoại cũng bấm in thẳng ra bếp không cần hộp thoại OS).
4. **Danh sách Trả hàng (`/admin/returns`) & Xuất dùng nội bộ (`/admin/internal-use`)**:
   - Tách màn hình tra cứu/lập phiếu **Trả hàng bán** độc lập với `/admin/invoices`, và màn hình **Xuất dùng nội bộ** tách bạch với Xuất hủy (`WASTE`) trên `AccountingEntry` / `InventoryTransaction`.

---

### Phase 3: Khách hàng nâng cao, Voucher hàng loạt, Storefront Online & Delivery
1. **Chính sách giá, Voucher/Coupon & Công nợ Khách hàng**:
   - `src/app/admin/promotions/page.tsx` + `src/app/api/admin/vouchers/route.ts`: tạo đợt phát hành N mã coupon/voucher (prefix, số lượng, hạn dùng, đối tượng hạng, tự động sinh hoặc nhập mã), tích hợp kiểm tra & đánh dấu đã dùng trong `checkout`.
   - `src/app/admin/customers/page.tsx` + `src/app/api/admin/customers/debt-alerts/route.ts`: cấu hình hạn mức nợ (`creditLimit`) & ngày đến hạn (`debtDueDate`), tự động cảnh báo khi POS cho ghi nợ vượt hạn mức và danh sách khách cần nhắc nợ (kèm nút gửi nhắc nợ Zalo/SMS/Email).
2. **Website Đặt hàng & Thực đơn điện tử công khai (`/store` & `/store/[branchSlug]`)**:
   - `src/app/store/[branchSlug]/page.tsx` + `src/app/api/store/[branchSlug]/*`:
     - Không cần QR bàn — khách chọn **Mang đi (tự đến lấy)** hoặc **Giao hàng** (nhập địa chỉ, SĐT, khung giờ nhận), áp mã voucher, thanh toán VietQR/MoMo/VNPay hoặc COD.
     - Tự đẩy đơn vào hàng chờ duyệt POS + thông báo realtime + theo dõi trạng thái đơn (`/store/track/[orderId]`).
3. **Đối tác Giao hàng & Tích hợp ShopeeFood / GrabFood**:
   - `src/app/admin/delivery-partners/page.tsx` + `src/app/api/admin/delivery-partners/route.ts`: quản lý đối tác giao hàng, `%` chiết khấu hoa hồng, đối soát doanh thu & công nợ.
   - `src/app/api/integrations/delivery/[provider]/webhook/route.ts`: adapter chuẩn hóa payload đơn từ ShopeeFood / GrabFood (kèm trang mô phỏng Sandbox nhận đơn thử nghiệm trong `/admin/delivery-partners` để test end-to-end khi chưa có token đối tác thật).

---

### Phase 4: Nhân sự Chấm công, Hoa hồng, Tính lương tự động & Hóa đơn điện tử
1. **Lịch làm việc & Chấm công (`/admin/staff/schedule`, `/admin/staff/attendance`)**:
   - Thiết lập ca mẫu (`Ca sáng`, `Ca chiều`, `Ca tối`, `Full-time`), xếp lịch tuần kéo-thả/lưới theo nhân viên.
   - **Chấm công QR động / PIN / Máy chấm công (CSV/API)**: màn hình kiosk `/attendance-kiosk` tạo mã QR xoay vòng mỗi 30 giây hoặc quét mã nhân viên để check-in/check-out.
   - Engine tính công (`src/lib/hr/attendance.ts`): tự động tính **đi muộn / về sớm** (phút & mức phạt theo cấu hình), **làm thêm giờ (OT)**, và **chấm công nửa ngày (`0.5` công)** linh hoạt.
2. **Hoa hồng & Bảng tính lương tự động (`/admin/staff/commissions`, `/admin/staff/payroll`)**:
   - `CommissionRule`: quy tắc hoa hồng theo `%` doanh thu, theo món/dịch vụ cụ thể hoặc theo doanh số tư vấn bán hàng (gắn `servedByUserId` / `sellerUserId` trên `Order`/`OrderItem`).
   - `src/lib/hr/payroll.ts`: tự động tổng hợp dữ liệu chấm công (giờ/ca/ngày công/tháng) + OT + hoa hồng + thưởng − phạt đi muộn/về sớm − tạm ứng để sinh **Bảng lương tháng**, chốt lương và hạch toán chi trả sang **Sổ quỹ (`CashEntry`)** & **Kế toán (`AccountingEntry`)**.
3. **Tích hợp Hóa đơn điện tử & Thuế (`/admin/e-invoices`)**:
   - `src/lib/einvoice/provider.ts`: interface pluggable (`SANDBOX`, `MISA_MEINVOICE`, `VNPT_INVOICE`, `VIETTEL_SINVOICE`) kèm dữ liệu xuất XML/JSON theo chuẩn Nghị định 123 / Thông tư 78.
   - Cho phép phát hành hóa đơn điện tử từ màn hình thanh toán `/pos` hoặc phát hành hàng loạt tại `/admin/e-invoices`, lưu số hóa đơn, ký hiệu, mã tra cứu và in link/QR tra cứu lên bill.

---

### Phase 5: Marketing Đa kênh, Phân tích Chuyên sâu & Dự báo/Cảnh báo
1. **Marketing & Giữ chân CSKH (`/admin/marketing`)**:
   - Quản lý chiến dịch theo tập khách hàng (sinh nhật trong tháng, khách VIP, khách 30 ngày chưa quay lại, khách sắp hết hạn điểm).
   - `src/lib/marketing/channels.ts`: adapter gửi **Zalo OA / ZNS**, **SMS**, **Email** (tích hợp cấu hình API key trong Thiết lập + chế độ Log/Sandbox xem trước nội dung tin nhắn và tỷ lệ gửi thành công).
2. **Phân tích Chuyên sâu (`src/app/admin/reports/page.tsx` mở rộng)**:
   - **Phân tích Hiệu quả Thực đơn (Menu Engineering Matrix)**: phân loại món theo Độ phổ biến × Biên lợi nhuận (`Ngôi sao`, `Bò sữa`, `Câu hỏi`, `Cần xem xét`).
   - **Phân tích Hiệu quả Phòng/Bàn**: doanh thu/bàn, thời gian phục vụ trung bình, tỷ lệ lấp đầy theo khung giờ.
   - **Phân tích Tần suất Khách hàng (RFM)**: phân khúc khách mới, trung thành, có nguy cơ rời bỏ (`Churn Risk`), giá trị vòng đời (CLV).
3. **Dự báo & Cảnh báo Thông minh (`/admin/forecasts`)**:
   - `src/lib/analytics/forecast.ts`:
     - **Dự báo doanh thu** 7–30 ngày tới theo dữ liệu lịch sử cùng thứ trong tuần (Weighted Moving Average + Seasonal Index).
     - **Dự báo tiêu thụ nguyên liệu** dựa trên công thức BOM + xu hướng bán ra → tính **số ngày tồn kho còn lại (Days of Supply)** cho từng nguyên liệu.
     - **Trung tâm Cảnh báo chủ động**: tồn kho chạm định mức, sắp hết hàng trong `N` ngày tới, lô FEFO sắp hết hạn, khách vượt hạn mức công nợ, món có biên lợi nhuận âm/thấp.

---

## 5. Kế hoạch Kiểm thử & Xác minh (Verification Plan)

### Kiểm thử tự động
Sau từng phase và khi hoàn tất:
- `npx prisma validate && npx prisma migrate deploy && npx prisma generate`
- `npm run typecheck`
- `npm run lint`
- `npm run test:run` (bổ sung unit & integration tests cho: tính tiền dịch vụ theo giờ, validate/đổi voucher batch, tính công đi muộn/OT/nửa ngày, tính lương & hoa hồng, thuật toán dự báo tiêu thụ, 2FA TOTP verification, RBAC permission matrix).
- `npm run test:kiot-parity` (cập nhật bổ sung danh sách route mới vào parity check).

### Kiểm thử thủ công (E2E UI/UX)
1. Kiểm tra `AppShell` trên Desktop (`1440×900`) và Mobile (`390×844`): dropdown 8 nhóm, POS Launcher, thông báo chuông realtime.
2. Kiểm tra `/pos` + `/waiter` + `/kds` + `/display`: gọi món thường + món tính giờ + combo, dùng phím tắt `F1–F10`, nhận chuông thanh toán từ `/waiter` & QR `/order/[qrToken]`.
3. Kiểm tra `/store/[branchSlug]` và mô phỏng đơn ShopeeFood/GrabFood vào POS.
4. Kiểm tra luồng HR trọn vẹn: xếp lịch → chấm công QR → tính OT/đi muộn/hoa hồng → chốt bảng lương → kiểm tra phiếu chi Sổ quỹ.
5. Kiểm tra 2FA TOTP, Import/Export Excel `.xlsx`, phát hành Hóa đơn điện tử sandbox và xem báo cáo Menu Engineering / RFM / Dự báo.

---

## 6. Điểm cần bạn xác nhận trước khi bắt đầu code

1. **Phạm vi & Thứ tự thực hiện:** Bạn muốn mình triển khai tuần tự từ **Phase 1 → Phase 5** (cập nhật dần theo từng phase và test sạch từng bước), hay ưu tiên đặc biệt một cụm nào làm trước?
2. **Các tích hợp bên thứ ba (HĐĐT, Zalo ZNS/SMS/Email, ShopeeFood/GrabFood, In LAN ESC/POS):** Mình sẽ thiết kế theo kiến trúc **Pluggable Adapter** (chạy ngay được với chế độ **Sandbox/Mô phỏng** đầy đủ UI & DB, đồng thời sẵn chỗ điền API Key/Webhook thật khi bạn kết nối nhà cung cấp). Bạn có đang dùng sẵn nhà cung cấp cụ thể nào (VD: MISA meInvoice, Zalo OA, Viettel...) để mình ưu tiên đúng format của hãng đó không?
3. **URL các trang Admin:** Giữ nguyên đường dẫn `/admin/*` hiện tại (chỉ gom nhóm menu dropdown trên `AppShell`) để tương thích toàn bộ test hiện có, bạn đồng ý chứ?
