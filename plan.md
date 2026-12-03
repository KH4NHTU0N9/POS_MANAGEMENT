# Kế hoạch Tối ưu UI/UX Gọn Gàng & Chuẩn Vận Hành Thực Tế — POS_MANAGEMENT

## 1. Bối cảnh & Chẩn đoán Hiện trạng Từ Mã nguồn Thực tế

Sau khi rà soát toàn bộ giao diện đang chạy tại `http://localhost:3000` (viewport `1440×900`) và kiểm tra cấu trúc mã nguồn các màn hình cốt lõi (`AppShell.tsx`, `KiotWorkspaceLayout.tsx`, `admin/menu/page.tsx` 5.017 dòng, `admin/page.tsx` 1.119 dòng, `admin/invoices/page.tsx`, `admin/inventory/page.tsx`, `admin/tables/page.tsx`, `pos/PosTopBar.tsx`, `pos/OrderCartPanel.tsx` 1.266 dòng, `kds/page.tsx` 2.545 dòng, `store/[branchSlug]/page.tsx`), các nguyên nhân chính khiến giao diện hiện tại **nhiều chữ, rối mắt và tốn diện tích thao tác** gồm:

| Khu vực | Vấn đề quan sát được trong code & UI thực tế | Tác động khi nhân viên/chủ quán dùng thật |
|---|---|---|
| **1. Phần đầu trang Admin (`AppShell.tsx`)** | Header trang dùng `py-6 sm:py-8`, tiêu đề lớn `text-3xl`, subtitle luôn bung dài khiến khối nút hành động bên phải (`right`) thường xuyên rớt xuống hàng thứ 2 (mất `~135px` chiều dọc). | Trước khi thấy dòng dữ liệu đầu tiên trên `/admin/menu`, tổng thanh menu + header + 2 hàng tab + 3 thẻ KPI + thanh tìm kiếm ngốn tới **~460px / 900px** (~51% màn hình). |
| **2. Thẻ KPI & Thông báo thừa** | Nhiều trang (`invoices`, `tables`, `customers`, `menu`, `inventory`) lặp lại dải `4 thẻ KPI` lớn dù không cần theo dõi liên tục, thậm chí dành nguyên 1 thẻ 25% chiều ngang cho dòng chữ `"Trạng thái xử lý / Thông báo: Đồng bộ thành công"`. | Loãng thông tin quan trọng, đẩy bảng dữ liệu xuống dưới màn hình. |
| **3. Chưa đồng nhất Layout Admin** | 5 trang mới (`returns`, `internal-use`, `delivery-partners`, `e-invoices`, `attendance`) đã dùng `KiotWorkspaceLayout` (lọc trái + bảng phẳng + drawer phải), còn các trang dùng hàng ngày (`menu`, `invoices`, `customers`, `inventory`, `tables`, `suppliers`) lại mỗi trang 1 kiểu card/bảng lồng nhau. | Người dùng phải làm quen lại bố cục khi chuyển giữa Hóa đơn ↔ Trả hàng, Khách hàng ↔ Công nợ, hoặc Hàng hóa ↔ Xuất nội bộ. |
| **4. Quá tải thị giác tại `/admin/menu`** | Xếp **2 hàng tab pill** chồng lên nhau, bên dưới là **card lồng bảng** cho từng món kèm tới **5 badge màu** (`Beverage`, `Quầy bar`, `Thuế: Food`, `ĐVT: Ly`, `Đang bán`) trên cùng 1 dòng. | Rất khó quét nhanh danh sách 50–200 món; phải cuộn dài và tìm từng nút sửa/xóa nhỏ. |
| **5. Thanh công cụ `/pos` (`PosTopBar.tsx`)** | Nhồi **10–12 nút/link** trên một thanh `52px` (`Mở ca`, `Đặt bàn`, `Cuối ngày`, `Màn hình khách`, `QR/Gọi món`, `Online`, `Lễ tân`, `Phục vụ`, `Bếp KDS`, `Phím tắt`, `Đổi NV`, `Đăng xuất`). Trên màn cảm ứng `1024px–1366px`, nhiều nút bị ẩn chữ (`hidden 2xl:inline`), chỉ còn hàng icon sát nhau. | Thu ngân dễ bấm nhầm hoặc mất thời gian tìm nút; giao diện bị "ngợp". |
| **6. Giỏ hàng & Sơ đồ bàn `/pos`** | `OrderCartPanel` gắn quá nhiều badge nhỏ `10px` (`PENDING`, `Món 1`, `HELD`, nút Timer, nút lặp, nút xóa) trên mỗi dòng món; phần giảm giá/khách/ghi chú có lúc đẩy hoặc làm chật khu vực nút `Thanh toán`. | Khi quán đông khách giờ cao điểm, thao tác chạm dễ sai và mắt bị phân tán bởi quá nhiều màu badge. |
| **7. Storefront (`/store/[branchSlug]`) & `/kds`** | Trên `/store/[branchSlug]`, món chưa có ảnh vẫn render hộp placeholder vuông `1:1` màu xám khổng lồ, khiến 4 món đã chiếm 2 hàng dài. Trên `/kds`, màn hình bếp nhiều nút điều khiển phụ hơn thông tin món cần nấu. | Khách hàng phải cuộn nhiều khi xem menu online; đầu bếp khó đọc lướt nhanh từ khoảng cách 1.5–2m. |

### 1.1 Tổng quan Khảo sát Trực tiếp KiotViet FnB (`0901776487`)

Khảo sát trực tiếp DOM trên hệ thống KiotViet FnB thật tại `https://fnb.kiotviet.vn/0901776487/man/#/DashBoard` (tài khoản Admin `0901776487` — `Trần Khánh Tường`, 1 chi nhánh `Chi nhánh trung tâm`, gói dùng thử không giới hạn tính năng, phiên bản POS `26.11.31`):
- **Rào cản truy cập**: **Không có** captcha, 2FA hay giới hạn phiên khi đăng nhập; toàn bộ màn hình Back-Office (`/man/#/...`), POS (`/pos/#/...`) và hệ thống Thiết lập (`#/PosParameter`) đều truy cập trực tiếp thành công.
- **Ghi chú các route điều hướng có điều kiện / redirect trên KiotViet FnB**:
  - `#/Transfers` (Chuyển hàng): tự động redirect về `#/DashBoard` do gian hàng khảo sát chỉ có 1 chi nhánh (`Chi nhánh trung tâm`).
  - `#/OrderReport`, `#/LiabilitiesReport`, `#/SmsEmail`, `#/eInvoice`, `#/MenuTranslation` trên `/man/`: tự động redirect về `#/DashBoard` trong cấu hình FnB hiện tại (Hóa đơn điện tử chạy app riêng `https://einvoiceapp.kiotviet.vn/man/system/onboarding`; Thực đơn đa ngôn ngữ bật trong `#/PosParameter#menu-and-inventory`).
  - `/pos/#/waiter`, `/pos/#/order`, `/pos/#/customer-display`: **không tồn tại** route riêng trong web bundle KiotViet POS (Router POS chỉ gồm `login`, `cashier`, `kitchen`, `reception`, `sub-screen`, `limit-time`, `verify-otp`). Ngược lại, `POS_MANAGEMENT` đã có sẵn `/waiter`, `/order/[qrToken]`, `/pay`, `/attendance-kiosk` và `/store/*`.

### 1.2 Ma trận Đối chiếu Toàn bộ Phân hệ Back-Office, Thiết lập & Màn hình Vận hành (KiotViet FnB ↔ `POS_MANAGEMENT`)

| Phân hệ / Nhóm | Màn hình KiotViet FnB (Route thực tế) | Thành phần / Chức năng cốt lõi trên KiotViet | Trạng thái đối chiếu trong `POS_MANAGEMENT` |
|---|---|---|---|
| **Đăng nhập & Onboarding** | `/login` + Popup `Chào mừng...` | Form `Tên gian hàng`, `Tên đăng nhập`, `Mật khẩu` (nút hiện/ẩn), `RememberMe`, `Quên mật khẩu?`, nút `Quản lý` / `Bán hàng`; Popup onboarding (Thời gian hoạt động, 6 Mô hình bán hàng, checkbox `Dữ liệu mẫu`). | `[Đã có /auth/admin & PosLoginModal — thiếu nút chọn nhanh Quản lý/Bán hàng tại 1 màn login chung & wizard onboarding gian hàng mẫu]` |
| **Shell Back-Office** | `.kv-header-wrapper` (8 nhóm + tiện ích phải) | 8 nhóm (`Tổng quan`, `Thực đơn`, `Kho hàng`, `Phòng/Bàn`, `Đơn hàng`, `Khách hàng`, `Nhân viên`, `Khác`), cụm `Thu ngân` + dropdown `Lễ tân` / `Nhà bếp`, Hỗ trợ `?` (10 mục driver/proxy/desktop app), Thiết lập `⚙`, Tài khoản `#/Account`, widget dùng thử. | `[Đã có src/components/AppShell.tsx — thiếu launcher /reception, thiếu /docs trong NAV_GROUPS, thiếu lộ trình menu Sản xuất / HĐ đầu vào / Phiếu đặt hàng / Thuế & Kế toán / Bán Online]` |
| **Vận hành: Thu ngân** | `/pos/#/cashier` | Header `Phòng bàn` / `Thực đơn`, chế độ nhập SL (`F6`), chuông, máy in, Menu Drawer (`Quản lý`, `Nhà bếp`, `Lễ tân`, `Màn hình phụ`, `Báo cáo cuối ngày`, `Lập phiếu thu`, `Chọn hóa đơn trả hàng`, `Xem danh sách đặt bàn`, `Cài đặt chung`, `Thiết lập giá`, `Món có sẵn trong đơn`, `Phím tắt`, `Đổi mật khẩu`), tạo KH nhanh 2 tab, `Lịch sử báo bếp`, `F6/F8/Home/Ctrl+Alt/Alt+1`. | `[Đã có /pos (CashierPage) — thiếu F6, chuông, Thiết lập máy in, 6 modal Menu Drawer (Lập phiếu thu, Chọn HĐ trả hàng, Thiết lập giá, Món có sẵn, Cài đặt chung, Đổi MK), tạo KH 2 tab inline & Lịch sử báo bếp]` |
| **Vận hành: Lễ tân** | `/pos/#/reception` | Màn hình vận hành độc lập không cần quyền Admin: Tab `Theo lịch` (Mini-calendar, `Chờ xếp bàn`, 4 trạng thái, `Ngày/Tuần/Tháng` `00:00–23:00`, `Xuất file`, `Đặt bàn F1`), Tab `Theo danh sách` (8 cột, lọc quá giờ/sắp đến), Modal `Thêm mới đặt bàn` (`Tìm KH F4` + tạo KH inline, Người lớn/Trẻ em, Thời lượng, `Xem bàn trống`, Đặt cọc, Món đặt trước, `Lưu & In`). | `[Chưa có route /reception — PosTopBar.tsx:300-309 & AppShell.tsx:126 đang trỏ về /admin/reservations (bị khóa ADMIN/MANAGER tại admin/layout.tsx:19-23)]` |
| **Vận hành: Nhà bếp** | `/pos/#/kitchen` | Tab `Ưu tiên` / `Theo món` / `Theo phòng/bàn`, 2 cột `Chờ chế biến` & `Đã xong/ Chờ cung ứng`, `Tìm hàng hóa`, drawer `Lọc theo nhóm hàng`, modal `Cài đặt` bếp (combo, món ẩn bếp, sắp xếp cung ứng), modal bảng `Báo hết / Báo còn món` theo phạm vi. | `[Đã có /kds (src/app/kds/page.tsx) — thiếu tab Ưu tiên, Tìm hàng hóa, Lọc theo nhóm hàng, modal Cài đặt bếp & bảng Báo hết/Báo còn theo phạm vi]` |
| **Vận hành: Màn hình phụ** | `/pos/#/sub-screen` | Màn hình chờ chào mừng + slideshow ảnh quảng cáo `Màn hình chờ` (tối đa 9 ảnh `1280×730`) và `Màn hình đơn hàng & thanh toán` (tối đa 9 ảnh `600×680`) cấu hình từ `#/PosParameter#secondary-display`. | `[Lỗi wiring/stub tại src/app/display/page.tsx:45-56 — hardcode PROMO_HIGHLIGHTS (WELCOME10, GIAM50K), chưa đọc /api/admin/promotions & cấu hình ảnh slide]` |
| **Vận hành mở rộng (POS_MANAGEMENT)** | *(Web bundle KiotViet không có `/pos/#/waiter`, `/pos/#/order`, `/pos/#/customer-display`)* | — | `[Đã có sẵn trong POS_MANAGEMENT: /waiter, /order/[qrToken], /pay, /attendance-kiosk, /store/*]` |
| **Back-Office: Tổng quan** | `#/DashBoard` | Bộ lọc chi nhánh, KPI `Bức tranh kinh doanh`, `Doanh thu thuần`, `Lượng khách hàng`, khối `Hiệu quả thực đơn` (`Theo nhóm`/`Theo loại`, TB/món, TB/đồ ăn, TB/đồ uống), Top 10, `Tình trạng hủy món` (3 chip), `Kênh bán hàng`, banner `Giao món`/`Thanh toán`/`Vay vốn`/`Khuyến mại`. | `[Đã có /admin (page.tsx & DashboardMetrics.tsx) — thiếu khối Hiệu quả thực đơn, biểu đồ Lượng khách hàng, 3 chip Tình trạng hủy món & Số khách/đơn]` |
| **Thực đơn: Món** | `#/Products` | `Món mới` dropdown (`Món`, `Topping`, `Dịch vụ`, `Combo, Buffet`), `Import`, `Xuất file`, `Tạo nhóm món` cha-con; lọc `Loại thực đơn`, `Loại món`, `Nhóm món`, `Tồn kho`, `Cho phép bán`, `Thuộc tính (Size)`, `Trạng thái`, `Vị trí`. | `[Đã có /admin/menu — thiếu dropdown 4 loại món mới, Tạo nhóm món cha-con, bộ lọc Loại thực đơn/Cho phép bán/Thuộc tính/Vị trí]` |
| **Thực đơn: Ghi chú món** | `#/ProductOptions` (`#/NoteTemplate`) | Nút `Nhóm ghi chú`, `Chọn từ thư viện`, `Remove tag`; lọc `Chi nhánh`, `Trạng thái áp dụng`, `Nhóm ghi chú`; bảng `Nhóm ghi chú` / `Ghi chú`. | `[Đã có /admin/menu?section=quick-notes — thiếu Nhóm ghi chú, Chọn từ thư viện, Remove tag & bộ lọc Chi nhánh/Trạng thái áp dụng]` |
| **Thực đơn: Bảng giá** | `#/PriceBook` | Nút `Tạo bảng giá`, `Import`, `Tùy chọn`, `Tạo hàng hóa`; lọc `Nhóm hàng`, `Giá bán` (`điều kiện` & `giá so sánh`); modal 2 tab (`Thông tin`, `Phạm vi áp dụng`), hiệu lực `dd/MM/yyyy HH:mm` & khung giờ/thứ/tháng. | `[Đã có /admin/menu?tab=pricing — thiếu tab Phạm vi áp dụng, hiệu lực theo giờ/thứ/tháng, bộ lọc so sánh giá & Import bảng giá]` |
| **Kho: Danh sách hàng hóa** | `#/WareHouse` | `Thêm mới` (`Nguyên vật liệu`, `CCDC`, `Món`, `Topping`), `Import`, `Xuất file`, `Tạo nhóm hàng` cha-con (3 radio); lọc `Nhóm quản lý`, `Thương hiệu`, `Thuộc tính`, `Vị trí`; cột `Định mức tồn`. | `[Đã có /admin/inventory — thiếu phân nhóm NVL/CCDC/Món bán, ImportExcelModal, Tạo nhóm hàng cha-con, cột Định mức tồn & lọc Thương hiệu/Vị trí]` |
| **Kho: Kiểm kho** | `#/StockTakes` | `Advanced search`, `Kiểm kho`, `Xuất file`; lọc Mã, Thời gian, Trạng thái (`Phiếu tạm`, `Đã cân bằng kho`, `Đã hủy`); bảng thêm `Ngày cân bằng`, `SL lệch tăng`, `SL lệch giảm`. | `[Đã có /admin/stocktakes — thiếu cột Ngày cân bằng, SL lệch tăng/giảm & Advanced search]` |
| **Kho: Xuất dùng nội bộ** | `#/InternalUse` | `Advanced search`, `Xuất dùng nội bộ`, `Xuất file`, `Tùy chọn`, `Lọc toàn thời gian`; lọc `Chi nhánh`, `Thời gian`, `Trạng thái`, `Loại xuất`, `Người tạo`, `Người xuất`, `Người nhận`. | `[Lỗi wiring tại src/app/admin/internal-use/page.tsx:157-176 (đọc invData.materials thay vì invData.items) — thiếu lọc Người tạo/Người xuất/Người nhận/Chi nhánh]` |
| **Kho: Xuất hủy** | `#/DamageItems` | Tách thành phân hệ độc lập: `Advanced search`, `Xuất huỷ`, `Xuất file`, `Tùy chọn`, `Lọc toàn thời gian`; bảng 7 cột (`Mã xuất hủy`, `Thời gian`, `Chi nhánh`, `Người tạo`, `Tổng giá trị`, `Ghi chú`, `Trạng thái`). | `[Đã có gộp WASTE trong /admin/purchase-returns — thiếu route/màn hình tách riêng /admin/damage-items như KiotViet]` |
| **Kho: Sản xuất hàng hóa** | `#/Manufacturing` | `Advanced search`, `Sản xuất`, `Xuất file`, `Lọc toàn thời gian`; lọc Chi nhánh, Thời gian, Trạng thái; bảng `Mã sản xuất`, `Thời gian`, `Mã hàng`, `Tên hàng`, `Số lượng`, `Trạng thái`. | `[Chưa có route/component /admin/manufacturing]` |
| **Kho: Chuyển hàng** | `#/Transfers` *(redirect `#/DashBoard` do 1 chi nhánh)* | Chuyển kho giữa các chi nhánh (trạng thái `Phiếu tạm`, `Đang chuyển`, `Đã nhận`, `Đã hủy`). | `[Đã có /admin/transfers đầy đủ luồng 2 bước gửi-nhận]` |
| **Nhập: Nhập hàng** | `#/PurchaseOrder` | `Advanced search`, `Nhập hàng`, `Xuất file`, nút `Nhập hàng ngay`; lọc mã phiếu, thời gian, trạng thái, `Chi phí nhập hàng`. | `[Đã có /admin/purchases — thiếu nút Nhập hàng ngay, Advanced search & lọc Chi phí nhập hàng]` |
| **Nhập: Hóa đơn đầu vào** | `#/PurchaseInvoice` | Kết nối Cơ quan Thuế lấy hóa đơn điện tử đầu vào (`Chưa có kết nối với Cơ quan Thuế`, nút `Kết nối ngay`). | `[Chưa có route/component /admin/purchase-invoices]` |
| **Nhập: Trả hàng nhập** | `#/PurchaseReturns` | `Advanced search`, `Trả hàng nhập`, `Xuất file`, `Cài đặt cột`, `Lọc toàn thời gian`; bảng thêm `VAT hoàn hàng`, `Giảm giá`, `NCC cần trả`, `NCC đã trả`. | `[Đã có /admin/purchase-returns — thiếu cột VAT hoàn hàng, Giảm giá, NCC cần trả/đã trả, Cài đặt cột & Lọc toàn thời gian]` |
| **Nhập: Nhà cung cấp** | `#/Suppliers` | `Nhóm NCC` (`Tạo mới`), `Import`, `Xuất file`; lọc `Tổng mua` (`Từ`/`Tới`), `Nợ hiện tại` (`Từ`/`Tới`); modal thêm `CCCD`, địa chỉ 3 cấp, `Thông tin xuất hóa đơn` (`MST`, `Công ty`). | `[Đã có /admin/suppliers — thiếu Nhóm NCC, lọc khoảng Tổng mua/Nợ hiện tại, CCCD/địa chỉ 3 cấp & Thông tin xuất HĐ]` |
| **Phòng/Bàn** | `#/TableAndRoom` | `Advanced search`, `Tạo khu vực` + Modal `Thêm khu vực` CRUD, `Tải tất cả mã QR`, `Import`/`Xuất file`; cột `Số thứ tự`, `Xem mã QR`. | `[Đã có /admin/tables — thiếu Modal Thêm khu vực CRUD, cột Số thứ tự, Tải tất cả mã QR hàng loạt & Advanced search]` |
| **Gọi món qua mã QR** | `#/E-Menu?page=onboarding` | Màn hình onboarding & cấu hình tự gọi món qua QR (`Tiết kiệm nhân sự`, `Phục vụ nhanh`, `Tăng doanh thu`, `Quản lý linh hoạt`, nút `Thiết lập ngay`). | `[Đã có /order/[qrToken] cho khách — thiếu trang cấu hình Back-Office /admin/e-menu]` |
| **Đơn hàng: Hóa đơn** | `#/Invoices` | `Advanced search`, `Nhận gọi món`, `Xuất file`, `Cài đặt cột`, `Lọc toàn thời gian`; lọc `Trạng thái giao hàng`, `Bảng giá`, `Phòng/Bàn` (khu vực + bàn); cột `Thời gian (Giờ đi)`, `Tổng sau giảm giá`. | `[Đã có /admin/invoices — thiếu Nhận gọi món, Cài đặt cột, Lọc toàn thời gian, Advanced search & lọc Trạng thái giao hàng/Bảng giá/Phòng bàn]` |
| **Đơn hàng: Trả hàng** | `#/Returns` | `Advanced search`, `Trả hàng`, `Xuất file`, `Cài đặt cột`, `Lọc toàn thời gian`; lọc `Phòng/Bàn`. | `[Đã có /admin/returns — thiếu lọc Phòng/Bàn, Lọc toàn thời gian & Advanced search]` |
| **Đơn hàng: Phiếu đặt hàng** | `#/Orders` & `#/OrdersAsEmail` | Quản lý đơn đặt hàng/email với bộ lọc mã phiếu/hàng/KH/thời gian giao/số bản ghi, bảng 19 cột, chi tiết có nút `Cập nhật`, `Trả hàng`, `In`, `Hủy`, `Xóa`, `Xuất ra file`. | `[Chưa có route/component /admin/orders]` |
| **Đơn hàng: Đối tác giao hàng** | `#/PartnerDelivery` | `Nhóm ĐTGH` (`Tạo mới`), `Import`, `Xuất file`, `Cài đặt cột`; lọc `Tổng phí giao hàng` (`Từ`/`Tới`), `Nợ hiện tại` (`Từ`/`Tới`). | `[Đã có /admin/delivery-partners — thiếu Nhóm ĐTGH, Import & lọc khoảng phí giao hàng/nợ]` |
| **Khách hàng** | `#/Customers` | `Nhóm khách hàng` (`Tạo mới`), `Advanced search`, `Import`; lọc `Ngày tạo`, `Sinh nhật`, `GD cuối`, `Tổng bán`, `Nợ hiện tại`, `Loại khách`, `Giới tính`, `Khu vực`; modal 2 tab (`Thông tin`, `Thông tin xuất hóa đơn` + `Tra cứu MST`, `CCCD`, `Hộ chiếu`, `Quốc tịch`, `Ngân hàng`, `STK`). | `[Đã có /admin/customers — thiếu Nhóm KH CRUD, 6 bộ lọc ngày/giới tính/khu vực/khoảng tiền & tab Thông tin xuất HĐ kèm Tra cứu MST]` |
| **CSKH Zalo & Khuyến mại** | `#/Interaction`, `#/Campaign` | `#/Interaction`: kết nối Zalo OA/ZNS + 6 kịch bản CSKH mẫu. `#/Campaign`: `Cài đặt cột`, lọc `Phát hành mã`, `Hiệu lực`, `Ngân sách đã dùng`, wizard chọn 4 hình thức KM. | `[Đã có /admin/marketing & /admin/promotions — thiếu 6 kịch bản mẫu ZNS, lỗi thiếu withBranchParam ở marketing/page.tsx:156; thiếu wizard 4 hình thức KM, lọc Phát hành mã/Hiệu lực & cột Ngân sách đã dùng]` |
| **Nhân viên (6 màn hình)** | `#/Employee`, `#/TimeSheet/update`, `#/TimeSheet`, `#/Paysheet`, `#/Commission`, `#/EmployerSetting` | `Employee`: cột `CMND/CCCD`, `Nợ và tạm ứng`, lọc `Phòng ban`/`Chức danh`, `Duyệt yêu cầu`, `Ẩn hiện cột`, `Nhập file`, `Khởi tạo (0/5 bước)`. `TimeSheet/update`: `Xem theo nhân viên`, `Lương dự kiến`. `TimeSheet`: `Duyệt chấm công`, `Phạt/thưởng ngày`, `Xem theo ca`, 5 trạng thái. `Paysheet`: `Kỳ hạn trả`, `Đã trả NV`/`Còn cần trả`, 4 trạng thái. `Commission`: xem theo `Hàng hóa`/`Nhân viên`, `Lợi nhuận tạm tính`. `EmployerSetting`: 5 tab cấu hình ca, lương, phụ cấp/giảm trừ/TNCN/BHXH, ngày lễ, Zalo mini app & máy chấm công vân tay. | `[Đã có /admin/staff, roles, schedule, attendance, commissions, payroll — thiếu /admin/staff/settings (#/EmployerSetting) và các cột/chế độ xem chi tiết nêu trên]` |
| **Sổ quỹ** | `#/CashFlow` | `Advanced search`, 2 nút `Phiếu thu` / `Phiếu chi`, `Cài đặt cột`, `Lọc toàn thời gian`; 4 KPI (`Quỹ đầu kỳ`, `Tổng thu`, `Tổng chi`, `Tồn quỹ`); lọc `Quỹ tiền` 4 loại (`Tổng quỹ`, `Tiền mặt`, `Ngân hàng`, `Ví điện tử`), `Hạch toán kết quả kinh doanh` (`Tất cả`/`Có`/`Không`). | `[Đã có /admin/cashflow — thiếu lọc Quỹ tiền 4 loại, KPI Quỹ đầu kỳ, lọc Hạch toán KQKD, 2 nút Phiếu thu/Phiếu chi & Cài đặt cột]` |
| **Báo cáo & BI** | `#/EndOfDayReport` .. `#/FinancialReport`, `#/SaleBIReport`, `#/ProductBIReport` *(ghi chú: `#/OrderReport`, `#/LiabilitiesReport` tự redirect `#/DashBoard`)* | 8 nhóm báo cáo chuẩn (`Cuối ngày` dọc/ngang, `Bán hàng`, `Hàng hóa`, `Khách hàng`, `Nhà cung cấp`, `Nhân viên`, `Kênh bán hàng`, `Tài chính` năm/quý/tháng) + 2 trang BI (`SaleBIReport`, `ProductBIReport`). | `[Đã có /admin/reports & /admin/forecasts — thiếu tách đủ 8 nhóm báo cáo dọc/ngang (Công nợ KH/NCC, Hàng bán theo NV/Kênh, Tài chính năm/quý/tháng)]` |
| **Bán Online, Thuế, HĐĐT & Thanh toán** | `#/Website`, `#/ZaloZMA`, `fbpos`, `#/TaxDeclaration`, `einvoiceapp` *(trên `/man/` `#/eInvoice` & `#/SmsEmail` redirect `#/DashBoard`)*, `#/payment`, `#/lending`, `#/KmaManagement#home` | Website 1 phút, Kích hoạt Zalo Mini App, Kết nối Facebook/Marketing API, Sổ kế toán & Tờ khai thuế HKD, Wizard 4 bước HĐĐT, Đăng ký Thanh toán QR 8 ngân hàng + VietQR Pay/Global + MoMo/ZaloPay, Gói vay vốn & Gói dịch vụ. | `[Đã có /store (Website), /admin/e-invoices (lỗi thiếu multi-select orderIds[] & preview payloadXml tại e-invoices/page.tsx:130,352-418 & route.ts:77-99); Chưa có /admin/tax-declaration, /admin/payment, ZaloZMA, Facebook POS]` |
| **Trung tâm Thiết lập** | `#/PosParameter` (6 nhóm / 20 mục) + `#/Surcharge`, `#/ExpensesOther`, `#/CancelDishReason`, `#/ProcessingSector`, `#/PrintTemplates`, `#/Users`, `#/Branches`, `#/AuditTrail`, `#/Account` | 6 nhóm (`Quản lý`, `Thuế & Kế toán`, `Tiện ích`, `Cửa hàng`, `Dữ liệu` [Khóa sổ theo ngày, Lịch sử thao tác, Xóa dữ liệu dùng thử], `Thiết bị` [Màn hình phụ, Cân điện tử]) + các route cấu hình thu khác, chi phí nhập, lý do hủy món, khu vực chế biến, cây mẫu in K80/A4, hồ sơ tài khoản & thiết bị đăng nhập. | `[Đã có /admin/settings, /admin/settings/printers, /admin/audit, /admin/branches, /admin/staff/roles — thiếu tổ chức 6 nhóm #/PosParameter, Khóa sổ ngày, Xóa dữ liệu dùng thử, Cân điện tử, Quản lý thu khác/Chi phí nhập, Lý do hủy món, Cây mẫu in & Thiết bị đăng nhập]` |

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
