# POSmangement — Hệ Thống Quản Lý Bán Hàng F&B Đa Chi Nhánh

Hệ thống POS F&B hoàn chỉnh (**Smart Ordering QR · POS Thu Ngân · Bếp KDS 2 Chế Độ · Màn Hình Phụ Khách Hàng · Kho FEFO/BOM · Công Nợ NCC · Báo Cáo P&L · Kiểm Toán Chống Gian Lận**), xây dựng trên **Next.js 16 (App Router + Turbopack)**, **Prisma 7 + PostgreSQL 16**, và **Socket.IO Realtime**.

> Hỗ trợ sẵn dữ liệu mẫu F&B chuẩn (thực đơn đồ uống & món ăn mẫu, BOM nguyên liệu FEFO, nhà cung cấp, ghi chú nhanh 1 chạm, lịch đặt bàn và cấu hình tích/đổi điểm) cùng tính năng upload ảnh món trực tiếp trong trang Quản trị.

---

## 1. Công Nghệ & Kiến Trúc Tổng Thể

| Thành phần | Công nghệ / Phiên bản trong mã nguồn |
|---|---|
| **Framework & UI** | Next.js `16.2.4` (App Router, Turbopack), React `19.2.4`, TypeScript `5`, Tailwind CSS `v4`, Recharts `3.8.0`, Lucide Icons |
| **Cơ sở dữ liệu & ORM** | PostgreSQL `16` (`docker-compose.yml` cổng `5433`), Prisma `7.8.0` + `@prisma/adapter-pg`, `pg` |
| **Realtime Server** | Custom Node HTTP Server (`server.ts`) tích hợp sẵn Socket.IO `4.8.3` (`/api/socketio`, hỗ trợ `@socket.io/redis-adapter` khi có `REDIS_URL`) |
| **Xác thực & Validation** | `jose` (JWT `HS256`), `bcryptjs` (12 rounds), `zod` `3.25` |
| **Kiểm thử tự động** | Vitest `4.1.5` (**17 file / 176 test** đơn vị, tích hợp DB thực & race-condition), E2E Flow (`scripts/test-flow.js`), SSR/API/Security Header Parity (`scripts/test-kiot-parity.js`) |

```mermaid
flowchart LR
  QR["Khách tại bàn (/order/[qrToken])"] -->|"QR Session HMAC + Socket.IO"| API["Next.js App Router API (92 routes)"]
  POS["Quầy Thu Ngân / Phục Vụ (/pos)"] -->|"Cookie Session + Idempotency"| API
  KDS["Màn Hình Bếp (/kds)"] -->|"Realtime branch:id:kds"| API
  CFD["Màn Hình Phụ Khách (/display)"] <-->|"Display Token HMAC + branch:id:display"| API
  ADM["Quản Trị HQ / Chi Nhánh (/admin/*)"] -->|"ADMIN Channel + RBAC"| API
  API -->|"FOR UPDATE · Triggers · CHECK"| PG[("PostgreSQL 16")]
  API <-->|"server.ts Eager Socket.IO"| IO(("Socket.IO Rooms"))
```

---

## 2. Danh Sách Đầy Đủ Các Chức Năng

### A. Quầy Bán Hàng POS (`/pos`) & Nghiệp Vụ Quán Ăn
- **Sơ đồ phòng/bàn & Đặt bàn trước (Lễ tân):**
  - Trạng thái bàn trực quan theo khu vực (`Tầng 1`, `Tầng 2`, `VIP`), badge cam cảnh báo khách đặt bàn sắp đến / quá giờ ngay trên thanh công cụ POS (`ReservationDrawer`).
  - Tạo phiếu đặt bàn kèm **thu tiền đặt cọc** (tự hạch toán `CashEntry INCOME` + `AccountingEntry 131_DEPOSIT`), chống đặt trùng khung giờ trên cùng bàn (`409 RESERVATION_CONFLICT`), hỗ trợ **đặt món trước (`preOrderItems`)**.
  - **1 chạm Nhận bàn (Seat):** tự tạo đơn, nạp sẵn món đặt trước, trừ kho BOM và tự động khấu trừ tiền cọc khi thanh toán. Hỗ trợ hủy đặt bàn kèm hoàn cọc (`CashEntry EXPENSE` đảo bút toán).
- **Gọi món tốc độ cao & Xử lý tình huống quán ăn:**
  - Chọn biến thể size (`Nhỏ / Lớn / Tiêu chuẩn`), nhóm tùy chọn / topping (`ModifierGroup` có ràng buộc `minSelect`/`maxSelect` & trừ kho theo nguyên liệu đính kèm).
  - **Ghi chú nhanh 1 chạm (`QuickNote`):** chip chọn nhanh theo danh mục (*Ít cay, Không hành, Đem ra trước, Đồ sống để riêng...*).
  - **Bán theo cân kg thập phân (`allowDecimalQty`) & Món thời giá (`isOpenPrice`):** hỗ trợ nhập trọng lượng `Decimal(12,3)` (VD: `1.25 kg`, tự nhân tỷ lệ BOM) và nhập giá bán theo ngày trực tiếp mà không bị chặn Manager PIN (vẫn ghi `AuditLog`).
  - **Quản lý đợt ra món (`Course` & `Hold / Fire`):** giữ món chờ khách yêu cầu rồi bấm ra món tới bếp.
- **Thao tác bàn & đơn linh hoạt (`SplitMergeTransferModal`):**
  - **Chuyển bàn** (kèm tùy chọn in phiếu báo chuyển bàn cho bếp).
  - **Gộp đơn** (tùy chọn giải phóng bàn cũ hoặc giữ bàn cũ ghép chung hóa đơn).
  - **Ghép nhiều bàn vật lý vào 1 hóa đơn (`OrderTable` M:N):** khóa nhiều bàn (`T01 + T02`) cùng lúc và giải phóng đồng bộ toàn bộ bàn khi thanh toán xong.
  - **Tách đơn** (tách theo món hoặc chia đều bằng nhau `EQUAL`) & **Chuyển món lẻ** trực tiếp sang bàn khác đang phục vụ.
- **Thanh toán đa phương thức, VietQR động & Khách hàng thân thiết:**
  - **1 Engine tính giá duy nhất** (`src/lib/pos/pricing.ts`): hỗ trợ giảm giá theo món, mã khuyến mại (`WELCOME10`, `GIAM50K`), chiết khấu đơn, phí phục vụ, phụ thu không chịu thuế, **VAT tách biệt (`Exclusive`) / đã gồm thuế (`Inclusive`)** và hỗn hợp nhiều thuế suất `8% / 10%` phân bổ làm tròn Hamilton không sai số 1 VNĐ.
  - **Multi-Tender Checkout:** thanh toán kết hợp nhiều phương thức trong 1 hóa đơn (`Tiền mặt + VietQR + Thẻ + Chuyển khoản + Công nợ khách hàng`).
  - **VietQR động chuẩn EMVCo CRC-16** tự điền đúng số tiền & nội dung chuyển khoản.
  - **Tích điểm, Đổi điểm trừ tiền & Tự nâng hạng:** cấu hình tỷ lệ tích điểm (`10.000đ = 1 điểm`), tỷ lệ đổi điểm (`1 điểm = 1.000đ`), trần đổi tối đa (`50%` hóa đơn), tự nâng hạng `Thường → Bạc → Vàng → VIP`; tự thu hồi điểm tích & hoàn trả điểm đã tiêu khi hoàn đơn (`/refund`).
- **In ấn chuẩn nhà hàng (`PrintBill`):**
  - In **Phiếu tạm tính (`PRE_BILL`)** có đếm lượt in chống gian lận (`BillPrintLog`), **Hóa đơn thanh toán (`RECEIPT`)** kèm mã VietQR và dòng đổi điểm.
  - **In tách phiếu bếp theo từng trạm chế biến** (`Bếp nóng HOT`, `Bếp lạnh COLD`, `Quầy bar BAR`) có ngắt trang riêng biệt (`page-break-before: always`) và bộ lọc in từng trạm.
  - In **Phiếu hủy món bếp (`KITCHEN_VOID`)** và **Phiếu báo chuyển bàn (`TABLE_TRANSFER`)**.
- **Đóng ca mù (Blind Shift Z-Report), Báo cáo cuối ngày & Offline Queue:**
  - Mở ca với tiền đầu ca, đóng ca ẩn số tiền kỳ vọng cho đến khi thu ngân nhập xong tiền thực kiểm, tự tính chênh lệch ca (`cashVariance`) và ghi sự kiện mở két `No-Sale`.
  - Xem nhanh **Báo cáo cuối ngày 4 tab** ngay trên `/pos` (`EndOfDayModal`).
  - Bộ đệm ngoại tuyến (`OfflineQueueDrawer`) hỗ trợ đồng bộ an toàn bằng `Idempotency-Key` khi mạng chập chờn.

### B. Màn Hình Phụ Khách Hàng (`/display`)
- Màn hình toàn trang tối giản dành cho iPad / màn hình phụ quay ra phía khách, đồng bộ tức thì qua Socket.IO (`branch:{id}:display`).
- **4 trạng thái tự động:**
  1. `IDLE`: Trưng bày thương hiệu quán, đồng hồ trực tiếp, ảnh thực tế các món nổi bật và ưu đãi đang chạy.
  2. `CART`: Hiển thị chi tiết từng món đang gọi, số lượng/đơn vị, giảm giá, đổi điểm, VAT và tổng tiền cỡ lớn.
  3. `PAYMENT`: Tự phóng to mã **VietQR động** kèm số tiền & nội dung chuyển khoản ngay khi thu ngân mở thanh toán QR.
  4. `PAID`: Hiệu ứng tích xanh *"Thanh toán thành công — Cảm ơn quý khách"* kèm chuông báo dịu nhẹ rồi tự quay về màn chờ.
- Ghép nối an toàn bằng link chứa **Display Token ký HMAC** (`/display?token=...`) mà không cần đăng nhập tài khoản nhân viên trên thiết bị phụ.

### C. Màn Hình Bếp KDS 2 Chế Độ (`/kds`)
- Chuyển đổi tức thì giữa **Theo bàn / Expo** (xem toàn bộ đơn từng bàn) và **Theo món (Batch Grouping)** (gom các món giống nhau để bếp nấu 1 mẻ).
- Đồng hồ SLA đổi màu cảnh báo dựa trên `OrderItem.createdAt`, chuông Web Audio khi có đơn mới / hủy món.
- Luồng trạng thái `PENDING → PREPARING → READY → SERVED` kèm nút **Hoàn tác (`Recall / Undo`)**.
- **1 chạm Báo hết món (86'ing):** tắt/bật tình trạng còn hàng của món/topping đồng bộ realtime tới toàn bộ máy POS và QR tại bàn.

### D. Khách Tự Gọi Món Qua QR (`/order/[qrToken]`) & Trang Thanh Toán (`/pay`)
- Khách quét mã QR gắn cố định tại bàn để xem thực đơn có hình ảnh, chọn size/topping/ghi chú, gửi yêu cầu gọi nhân viên / tính tiền realtime.
- Quy trình kiểm duyệt: nhân viên duyệt đơn QR (`QrApprovalDrawer`) trước khi trừ kho & đẩy bếp (bật/tắt trong thiết lập).
- Khi thanh toán xong hoặc đổi phiên bàn, `qrVersion` tự động tăng để vô hiệu hóa phiên QR cũ và ngắt kết nối Socket khách trước đó.

### E. Hệ Thống Quản Trị Backoffice Đa Chi Nhánh (`/admin/*`)
Hỗ trợ **HQ Admin (chuyển đổi tất cả chi nhánh hoặc từng chi nhánh)** và **Quản lý chi nhánh (khóa cứng phạm vi chi nhánh phụ trách)**:
1. **Tổng quan (`/admin`):** KPI doanh thu, đơn hàng, giá trị TB, món bán chạy, cảnh báo tồn kho thấp & lô sắp hết hạn.
2. **Hàng hóa & Thực đơn (`/admin/menu`):** CRUD danh mục, món ăn, biến thể size, bảng giá, **Upload/chỉnh sửa/xóa ảnh món**, cấu hình đơn vị tính / bán cân kg / món thời giá, BOM định lượng, Modifier và **Quản lý Ghi chú nhanh 1 chạm**.
3. **Phòng/Bàn (`/admin/tables`):** Quản lý khu vực, sức chứa, tạo/xoay vòng mã QR (`qrVersion`) và in mã QR bàn.
4. **Đặt bàn & Lễ tân (`/admin/reservations`):** Xem dạng **Danh sách** và **Lịch Timeline theo bàn (09:00–22:00)**, đặt cọc, chọn món đặt trước, xác nhận/nhận bàn/hủy hoàn cọc.
5. **Tồn kho FEFO (`/admin/inventory`):** Theo dõi tồn kho, hạn sử dụng theo lô (`StockBatch`), tiêu thụ tự động theo **FEFO (hết hạn trước xuất trước)** và chặn xuất lô đã hết hạn.
6. **Nhà cung cấp & Công nợ (`/admin/suppliers`):** Danh mục NCC, MST, theo dõi **công nợ phải trả TK 331**, thanh toán trả nợ NCC tự sinh phiếu chi & bút toán kế toán.
7. **Nhập hàng (`/admin/purchases`) & Trả hàng nhập (`/admin/purchase-returns`):** Nhập hàng theo lô/HSD, chọn NCC, nhập tiền trả trước (`paidAmount`) tự động ghi phần còn thiếu vào nợ NCC; trả hàng nhập tự giảm nợ NCC.
8. **Chuyển kho nội bộ 2 bước (`/admin/transfers`):** Chi nhánh gửi xuất hàng (`IN_TRANSIT` — trừ kho đi, lưu giá vốn & HSD FEFO) → Chi nhánh nhận kiểm đếm thực nhận (`countedQty`) và xác nhận nhập (`COMPLETED` — cộng kho đến, ghi nhận chênh lệch vận chuyển).
9. **Kiểm kho (`/admin/stocktakes`):** Kiểm đếm thực tế, tự tính chênh lệch số lượng/giá trị và đồng bộ lô kho.
10. **Khách hàng (`/admin/customers`):** Quản lý hồ sơ, hạng thành viên (`Thường / Bạc / Vàng / VIP`), điểm tích lũy + giá trị quy đổi VNĐ và thu công nợ khách.
11. **Hóa đơn (`/admin/invoices`):** Tra cứu hóa đơn chi tiết, hoàn tiền có kiểm soát, sổ bút toán kế toán kép chuẩn Thông tư 200 (`1111 / 1121 / 131 / 152 / 331 / 33311 / 5111 / 5212`) và bảng phân tách thuế GTGT.
12. **Khuyến mại (`/admin/promotions`):** Mã giảm giá `%` / tiền cố định, ngưỡng tối thiểu, thời hạn, quy tắc cộng dồn (`EXCLUSIVE`/`STACKABLE`) theo chi nhánh hoặc toàn chuỗi HQ.
13. **Sổ quỹ (`/admin/cashflow`):** Quản lý phiếu thu/chi tiền mặt (append-only, hủy bằng phiếu đảo bù trừ).
14. **Nhân viên (`/admin/staff`):** Quản lý tài khoản, phân vai trò 5 cấp, cấp/đổi mật khẩu & mã PIN, mở khóa tài khoản.
15. **Chi nhánh (`/admin/branches`):** Quản lý chi nhánh, thuế suất mặc định, phí phục vụ (chỉ HQ Admin).
16. **Báo cáo chuyên sâu (`/admin/reports`):**
    - **Tổng quan:** Doanh thu, COGS, Lãi gộp, lệch ca, phương thức thanh toán, biểu đồ theo ngày.
    - **Báo cáo cuối ngày (4 tab):** `Bán hàng` · `Thu chi` · `Hàng hóa` · `Kênh & Bàn`.
    - **Lợi nhuận từng món:** SQL đệ quy tính giá vốn BOM theo từng món, lãi gộp & `%` biên lợi nhuận.
    - **Tài chính P&L (Lãi ròng):** `Doanh thu gộp − Giảm giá − Đổi điểm − Hoàn trả = Doanh thu thuần − COGS = Lãi gộp − Chi phí vận hành − Xuất hủy kho (WASTE) = Lợi nhuận ròng`.
17. **Kiểm toán chống gian lận (`/admin/audit`):** Theo dõi bất thường in tạm tính (`PRE_BILL` in nhiều lần hoặc tổng tiền giảm sau khi in), hủy món sau khi đã báo bếp, sự kiện mở két `No-Sale`, nhật ký phê duyệt Manager Override và `AuditLog` toàn hệ thống.
18. **Thiết lập (`/admin/settings`):** Cấu hình tên quán, SĐT, VAT Inclusive/Exclusive, giới hạn in tạm tính, cho phép bán âm kho, duyệt đơn QR, tỷ lệ tích/đổi điểm, ngưỡng nâng hạng và phút nhắc đặt bàn.

---

## 3. Hướng Dẫn Cài Đặt & Cách Sử Dụng

### Yêu cầu hệ thống
- **Node.js** `>= 20.x` và `npm`
- **Docker** (chạy PostgreSQL 16 qua `docker-compose.yml`, hoặc PostgreSQL 16 cài sẵn)

### Bước 1: Cài đặt thư viện & biến môi trường
```bash
npm install
cp .env.example .env
```
Kiểm tra file `.env` (quan trọng: `AUTH_SECRET` bắt buộc **tối thiểu 32 ký tự**):
```env
DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5433/pos_management?schema=public"
AUTH_SECRET="thay-bang-chuoi-ngau-nhien-toi-thieu-32-ky-tu"
MOMO_WEBHOOK_SECRET="replace-with-momo-webhook-secret"
VNPAY_WEBHOOK_SECRET="replace-with-vnpay-webhook-secret"
NEXT_PUBLIC_APP_URL="http://localhost:3005"
NEXT_PUBLIC_VIETQR_BANK_ID="970436"
NEXT_PUBLIC_VIETQR_ACCOUNT_NO="0123456789"
NEXT_PUBLIC_VIETQR_ACCOUNT_NAME="POSMANGEMENT"
```
*(Biến tùy chọn cho production sau reverse proxy / nhiều node: `TRUSTED_PROXY_CIDRS`, `REALTIME_ALLOWED_ORIGINS`, `REDIS_URL`.)*

### Bước 2: Khởi động PostgreSQL 16, áp dụng Migration & Seed dữ liệu
```bash
# Khởi chạy container PostgreSQL 16 (cổng 5433)
docker compose up -d

# Áp dụng toàn bộ 4 migrations (0001_init .. 0004_kiotviet_parity) & generate Prisma Client
npx prisma migrate deploy
npx prisma generate

# Nạp dữ liệu mẫu idempotent (Thực đơn mẫu + Bàn + Kho FEFO + NCC + Ghi chú nhanh + Đặt bàn)
npm run prisma:seed
```
> **Lưu ý:** `prisma/seed.ts` chặn chạy khi `NODE_ENV=production` để tránh ghi đè dữ liệu thật.

### Bước 3: Khởi chạy ứng dụng (có Realtime Socket.IO)
- **Môi trường phát triển (Development):**
  ```bash
  PORT=3005 npm run dev:realtime
  ```
- **Môi trường chạy thật / tối ưu tốc độ (Production):**
  ```bash
  npm run build
  PORT=3005 npm run start:realtime
  ```
  *(Bạn có thể bỏ `PORT=3005` để chạy ở cổng mặc định `3000`. Luôn ưu tiên `dev:realtime` / `start:realtime` thay vì `next dev` / `next start` để Socket.IO gắn sẵn từ lúc khởi động server.)*

### Bước 4: Tài khoản mẫu & Đường dẫn truy cập

| Vai trò | Kênh đăng nhập | Tài khoản / SĐT | Mật khẩu / Mã PIN | Ghi chú |
|---|---|---|---|---|
| **Quản trị viên (HQ Admin)** | `/auth/admin` | `admin@krinnt.local` | `Admin@123456` | Toàn quyền HQ + đa chi nhánh. PIN duyệt Override: `246890` |
| **Quản lý chi nhánh (Manager)** | `/auth/admin` | `manager@krinnt.local` | `Manager@1234` | Quản lý chi nhánh phụ trách. PIN duyệt Override: `258091` |
| **Thu ngân (Cashier)** | `/pos` | `0900000001` | PIN `135790` | Mở/đóng ca, gọi món, đặt bàn, thanh toán, xem báo cáo cuối ngày |
| **Phục vụ (Waiter)** | `/pos` | `0900000004` | PIN `357910` | Gọi món, chuyển/gộp bàn, đặt bàn (không được thu tiền) |
| **Bếp trưởng (Chef)** | `/kds` | `0900000003` | PIN `468020` | Vận hành KDS 2 chế độ & báo hết món 86'ing |

> **Quan trọng về tách kênh bảo mật:** Tài khoản `ADMIN` và `MANAGER` **bị chặn cố ý (`403`)** khi đăng nhập bằng PIN trên `/pos` để chống lộ tài khoản quản trị ở quầy thu ngân. Hãy đăng nhập Quản trị/Quản lý tại **`/auth/admin`**, sau đó bấm nút **Bán hàng (`/pos`)** trên thanh điều hướng để sử dụng mọi thao tác POS. Mã PIN của Admin/Manager chỉ dùng trong hộp thoại **Phê duyệt Quản lý (Manager Override)** khi Thu ngân/Phục vụ cần hủy món, giảm giá sâu hoặc hoàn tiền.

**Các đường dẫn chính (thay `3005` bằng cổng bạn chạy):**
- Đăng nhập quản trị: `http://localhost:3005/auth/admin`
- Quản trị tổng quan: `http://localhost:3005/admin`
- Quầy POS bán hàng: `http://localhost:3005/pos`
- Màn hình bếp KDS: `http://localhost:3005/kds`
- Màn hình phụ khách hàng: `http://localhost:3005/display` *(hoặc bấm nút **Màn hình phụ** trên `/pos` để mở link có `?token=`)*
- Khách tự gọi món bàn `T01`: `http://localhost:3005/order/5pI90vBmD-Ai-6oAIskwTA` *(xem QR các bàn khác trong `/admin/tables`)*
- Tài liệu API/Hệ thống (yêu cầu đăng nhập Admin): `http://localhost:3005/docs`

### Bước 5: Chạy bộ kiểm thử tự động
```bash
# Kiểm tra kiểu TypeScript & chuẩn mã nguồn ESLint
npm run typecheck
npm run lint

# Chạy toàn bộ 17 file / 176 test (Unit, Integration PostgreSQL 16 & Concurrency Races)
npm run test:run

# Kiểm thử E2E & kiểm tra 20 trang SSR + 21 API + Security Headers trên server đang chạy
BASE_URL=http://127.0.0.1:3005 node scripts/test-flow.js
BASE_URL=http://127.0.0.1:3005 npm run test:kiot-parity
```

---

## 4. Các Biện Pháp Bảo Mật & Chống Gian Lận Đã Áp Dụng

Hệ thống được thiết kế theo mô hình **Phòng thủ nhiều lớp (Defense-in-Depth)** tham chiếu **OWASP API Security Top 10 (2023)** [1], **OWASP ASVS / Cheat Sheet Series** [2], **NIST SP 800-63B** [3] và **W3C CSP Level 3** [4].

### 4.1. Xác Thực, Phiên Làm Việc & Phân Kênh (`Auth & Session`)
| Biện pháp | Chi tiết kỹ thuật & Vị trí mã nguồn |
|---|---|
| **Băm mật khẩu & Chống Timing Attack** | Sử dụng `bcryptjs` với cost factor **12 rounds**; luôn thực hiện so sánh hằng thời gian với `DUMMY_BCRYPT_HASH` kể cả khi không tìm thấy tài khoản (`src/lib/auth/password.ts`) [2]. |
| **Chính sách mật khẩu & Chặn PIN yếu** | Mật khẩu `ADMIN`/`MANAGER` tối thiểu **12 ký tự** (nhân viên >= 8 ký tự); mã PIN 6–16 chữ số chặn danh sách PIN phổ biến, chữ số lặp (`111111`, `121212`) và dãy liên tiếp (`123456`, `654321`) (`src/lib/auth/policy.ts`) [3]. |
| **JWT `HS256` + Bảng `Session` thu hồi tức thì** | Token ký bằng `jose` (`HS256`, ép buộc `iss: "krinnt-pos"`, `aud: "krinnt-pos-web"`, `jti`, `AUTH_SECRET >= 32` ký tự) lưu trong cookie `HttpOnly`, `SameSite=Lax`, `Secure` (production) (`src/lib/auth/jwt.ts`, `src/lib/auth/cookies.ts`). Mọi yêu cầu đều đối chiếu `Session` còn hạn và `User.isActive = true` trong PostgreSQL (`src/lib/auth/session.ts`), đảm bảo đăng xuất hoặc khóa nhân viên có hiệu lực ngay lập tức. |
| **Tách kênh đăng nhập (`ADMIN` vs `POS`)** | `ADMIN` và `MANAGER` bắt buộc đăng nhập bằng mật khẩu tại `/auth/admin`; bị chặn `403` nếu dùng PIN trên `/api/auth/pos/login` (`canLoginPosChannel` trong `src/lib/auth/policy.ts`). |
| **Khóa tài khoản chống dò mật khẩu/PIN** | Tự động tăng `User.failedAttempts` và khóa tạm thời `User.lockedUntil` khi đăng nhập sai nhiều lần liên tiếp. |

### 4.2. Phân Quyền RBAC, Chống Leo Thang Đặc Quyền & Chống IDOR
| Biện pháp | Chi tiết kỹ thuật & Vị trí mã nguồn |
|---|---|
| **RBAC hạt mịn 5 vai trò · 32 quyền** | Tách biệt rõ `ADMIN`, `MANAGER`, `CASHIER`, `WAITER`, `CHEF` (`src/lib/auth/rbac.ts`). `MANAGER` không thể tạo/gán quyền `ADMIN` (`canAssignRole`). `WAITER` bị chặn `403` khi thanh toán (`order.checkout`) hoặc xem báo cáo cuối ngày. |
| **Bảo vệ 2 lớp (Edge Proxy + Server DAL)** | `src/proxy.ts` chặn sớm mọi truy cập chưa đăng nhập vào `/admin/*` và `/docs`; đồng thời `src/app/admin/layout.tsx` xác thực lại phiên trực tiếp từ DB qua `requireServerSession` (`src/lib/auth/dal.ts`) tránh tin cậy mù quáng vào middleware [5]. |
| **Cô lập phạm vi chi nhánh (Anti-IDOR)** | Mọi API & sự kiện Socket.IO kiểm tra `isBranchScopeAllowed` / `resolveScopedBranchId` (`src/app/api/admin/_helpers.ts`): nhân viên chi nhánh A không bao giờ đọc/sửa đơn hàng, bàn, tồn kho, khách hàng hay đặt bàn của chi nhánh B [1]. |

### 4.3. Chống Brute-Force & Chống Giả Mạo Header Proxy
| Biện pháp | Chi tiết kỹ thuật & Vị trí mã nguồn |
|---|---|
| **Dual-Key Persistent Rate Limit (PostgreSQL)** | Lưu bucket nguyên tử trong bảng PostgreSQL `RateLimitBucket` (`INSERT ... ON CONFLICT DO UPDATE`), giới hạn đồng thời theo cặp `(route, ip)` và `(route, normalizedIdentifier)` (`src/lib/auth/rate-limit.ts`). Kiểm tra bucket IP trước để kẻ tấn công không thể cố tình khóa tài khoản nạn nhân. |
| **Xác thực IP chuẩn CIDR (`TRUSTED_PROXY_CIDRS`)** | Bỏ qua hoàn toàn `X-Forwarded-For` và `X-Real-IP` trừ khi cấu hình `TRUSTED_PROXY_CIDRS` khớp IPv4/IPv6 CIDR (RFC 4291 / RFC 4632), chống giả mạo IP để vượt rate limit (`getClientIp` trong `src/lib/auth/rate-limit.ts`). |

### 4.4. Chống Gian Lận Nội Bộ POS & Bất Biến Dữ Liệu Kế Toán
| Biện pháp | Chi tiết kỹ thuật & Vị trí mã nguồn |
|---|---|
| **Sổ cái & Nhật ký Bất Biến ở tầng PostgreSQL** | Trigger `prevent_append_only_mutation()` (`BEFORE UPDATE OR DELETE`, trả mã lỗi `SQLSTATE 23001 — restrict_violation`) khóa cứng 4 bảng `AuditLog`, `BillPrintLog`, `CashEntry`, `AccountingEntry` (`prisma/migrations/0002_production_hardening/migration.sql`) [6]. Mọi giao dịch hủy/hoàn chỉ được ghi bổ sung bút toán đảo (`reversesEntryId`). |
| **Manager PIN Override dùng 1 lần (60s + SHA-256)** | Các hành vi nhạy cảm (giảm giá vượt ngưỡng, sửa giá món thường, hủy món sau báo bếp, hoàn tiền đơn đã thanh toán, mở két `No-Sale`, in lại tạm tính quá hạn mức) bắt buộc có `OverrideApproval` được phê duyệt bởi `ADMIN`/`MANAGER`, ràng buộc `constraintHash = SHA-256(action, resourceType, resourceId, params)` và tiêu thụ nguyên tử duy nhất 1 lần trong transaction (`src/lib/auth/override.ts`). |
| **Đóng ca mù (Blind Close Z-Report)** | Không trả `expectedCash` khi ca đang mở; thu ngân phải nhập số tiền thực đếm trước khi hệ thống chốt ca và công bố chênh lệch (`src/app/api/pos/shifts/route.ts`). |
| **Chặn gian lận in tạm tính (`PRE_BILL`)** | Ghi nhận `BillPrintLog` cho từng lượt in kèm `orderTotalAtPrint` và `printSeq`; chặn in khi còn món nháp chưa báo bếp (`409`), yêu cầu Manager Override nếu in quá `bill.max_pre_bill_prints`, và tự cảnh báo trên `/admin/audit` nếu tổng tiền sau đó giảm xuống hoặc đơn bị hủy. |
| **Chặn ghi nợ ma & kiểm soát giá từ Server** | Thanh toán công nợ (`DEBT`) bắt buộc chọn khách hàng (`400 CUSTOMER_REQUIRED_FOR_DEBT`); không bao giờ tin tổng tiền từ client — Server luôn tự tính lại từ `PriceBook`, `TaxRule`, `Promotion` và `LoyaltyConfig`. |

### 4.5. Toàn Vẹn Giao Dịch, Chống Race Condition & Kho FEFO
| Biện pháp | Chi tiết kỹ thuật & Vị trí mã nguồn |
|---|---|
| **Khóa bi quan theo thứ tự ID (`FOR UPDATE`)** | Khóa `Table`, `Order`, `Customer`, `Supplier`, `Reservation`, `InventoryBalance`, `StockBatch` theo thứ tự ID tăng dần trong transaction kèm `withSerializableRetry` cho lỗi `P2034` nhằm chống mất cập nhật (lost update) và chống deadlock AB-BA [6]. |
| **Ràng buộc tầng Database (`Partial Unique` & `CHECK`)** | `Order_one_active_per_table_uidx` đảm bảo tối đa 1 đơn chính đang hoạt động trên mỗi bàn; `CHECK` constraints chặn số lượng `<= 0`, tổng tiền / công nợ / tiền cọc / điểm quy đổi `< 0` (`0002_production_hardening`, `0004_kiotviet_parity`). |
| **Optimistic Concurrency Control & Idempotency** | `Order.version` ngăn 2 nhân viên ghi đè đồng thời (`409 ORDER_VERSION_CONFLICT`); `IdempotencyRecord` đảm bảo gọi lại cùng `Idempotency-Key` chỉ ghi DB 1 lần và trả `422` nếu nội dung payload bị thay đổi (`src/lib/idempotency.ts`). |
| **Chặn xuất kho lô hết hạn (FEFO)** | Khi xuất bán hoặc chuyển kho, truy vấn chỉ lấy `StockBatch` có `expiryDate IS NULL OR expiryDate >= NOW()`, ném lỗi `409 EXPIRED_INVENTORY` nếu tồn khả dụng bị kẹt trong lô hết hạn (`src/lib/enterprise/inventory.ts`). |

### 4.6. Bảo Mật Web, Socket.IO Realtime, Webhook & Upload Ảnh
| Biện pháp | Chi tiết kỹ thuật & Vị trí mã nguồn |
|---|---|
| **Strict Security Headers & Nonce CSP** | Per-request 128-bit cryptographic nonce trong `Content-Security-Policy` (`script-src 'self' 'nonce-...'`, `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`) tại `src/proxy.ts` kết hợp `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `HSTS` (production) và tắt `X-Powered-By` trong `next.config.ts` [4]. |
| **Chống Open Redirect** | `sanitizeNextPath` (`src/lib/auth/redirect.ts`) chặn URL ngoài domain (`https://...`, `//evil.com`, ký tự điều khiển) trên luồng đăng nhập. |
| **Socket.IO xác thực 4 lớp & Phòng tách quyền** | Kiểm tra `Origin`, xác thực 4 chế độ (Staff Cookie DB session / QR Token + `qrVersion` / Payment View Token HMAC / Display Token HMAC), giới hạn tốc độ sự kiện `join:*` và giới hạn tối đa 20 phòng/socket; tách riêng phòng `branch:{id}:pos`, `branch:{id}:kds`, `branch:{id}:display` (chặn `CHEF` tham gia phòng POS, chặn màn `/display` nhận dữ liệu giá vốn/nhân sự) (`src/lib/realtime.ts`). |
| **Bảo mật Webhook Thanh toán (MoMo / VNPay)** | Xác thực chữ ký **HMAC-SHA256** hằng thời gian, giới hạn dung lượng raw body (`WEBHOOK_MAX_BODY_BYTES`), lọc whitelist header lưu log, chống replay bằng khóa duy nhất `PaymentEvent(provider, providerEventRef)` (`src/app/api/webhooks/momo/route.ts`, `vnpay/route.ts`, `src/lib/payments/signature.ts`). |
| **Upload ảnh món kiểm tra Magic Bytes** | Không tin `Content-Type` hay đuôi file từ client: kiểm tra trực tiếp **file header magic bytes** (JPEG `FF D8 FF`, PNG `89 50 4E 47`, WebP `RIFF....WEBP`), giới hạn dung lượng `2 MB`, đổi tên sang UUID ngẫu nhiên, chỉ chấp nhận đường dẫn same-origin `/images/menu/*` hoặc `/api/uploads/menu/*` (chống XSS `javascript:`, SSRF và Path Traversal) (`src/lib/uploads/menu-image.ts`). |
| **Kiểm tra dữ liệu đầu vào & Chống SQL Injection** | 100% API validate body/query bằng `Zod`; mọi truy vấn SQL thô sử dụng `Prisma.sql` parameterized template (không nối chuỗi SQL). |

---

## 5. Tài Liệu & Nguồn Tham Chiếu

- **Tài liệu nội bộ:** [docs/PRD.md](docs/PRD.md) · [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- **[1]** OWASP API Security Top 10 (2023) — https://owasp.org/API-Security/editions/2023/en/0x11-t10/
- **[2]** OWASP Authentication & File Upload Cheat Sheets — https://cheatsheetseries.owasp.org/
- **[3]** NIST SP 800-63B Digital Identity Guidelines — https://pages.nist.gov/800-63-3/sp800-63b.html
- **[4]** W3C Content Security Policy Level 3 — https://www.w3.org/TR/CSP3/
- **[5]** Next.js Authentication & Data Access Layer Best Practices — https://nextjs.org/docs/app/guides/authentication
- **[6]** PostgreSQL 16 Explicit Locking & Trigger Documentation — https://www.postgresql.org/docs/16/explicit-locking.html
- **[7]** Thông tư 200/2014/TT-BTC — Chế độ Kế toán Doanh nghiệp — https://thuvienphapluat.vn/van-ban/Doanh-nghiep/Thong-tu-200-2014-TT-BTC-huong-dan-Che-do-ke-toan-Doanh-nghiep-263599.aspx
