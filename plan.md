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

## 2. Nguyên tắc Thiết kế UI/UX Vận hành Thực tế Áp dụng

1. **Data-First (>= 65% chiều cao màn hình cho nội dung chính)**:
   - Thanh tiêu đề trang Admin thu gọn về **1 dòng duy nhất (`~52–56px`)**: Tiêu đề gọn bên trái + nút thao tác chính bên phải (`flex-nowrap` trên desktop), không chiếm 2 tầng.
   - Bỏ toàn bộ thẻ *"Trạng thái xử lý / Thông báo"* khỏi lưới KPI; thông báo đồng bộ chuyển thành status chip nhỏ hoặc toast tự tắt sau 3 giây.
2. **Progressive Disclosure (Ẩn chi tiết phụ — Chỉ hiện thông tin cần quyết định)**:
   - Bảng chính tối đa **5–6 cột cốt lõi** (`Mã/Tên`, `Nhóm`, `Số liệu chính`, `Tiền/Tồn`, `Trạng thái`, `Thao tác`).
   - Toàn bộ chi tiết phụ (danh sách biến thể, định lượng BOM, lịch sử thanh toán, chứng từ liên quan, form chỉnh sửa) mở gọn trong **Slide-over Drawer bên phải** (`max-w-xl`) khi bấm vào dòng — không làm phình bảng chính.
3. **Kiểm soát Badge & Màu sắc ("1 Trạng thái = 1 Tín hiệu")**:
   - Giảm nhiễu màu sắc: chỉ dùng badge tô màu cho **trạng thái hành động/cảnh báo** (`Hết món 86`, `Quá hạn nợ`, `Chờ duyệt QR`, `Quá giờ SLA`). Các thuộc tính mô tả tĩnh (`Đơn vị tính`, `Nhóm hàng`, `Thuế`, `Trạm bếp`) hiển thị bằng chữ xám trung tính phân cách bởi dấu `·`.
   - Thống nhất hệ bo góc & độ nổi: bảng/card dùng `rounded-xl` + `border-slate-200` + `shadow-none`/`shadow-xs`; nút & input dùng `rounded-lg`; chỉ dùng `shadow-xl` cho Modal/Drawer đang nổi.
4. **Ergonomics Quầy Thu ngân, Phục vụ & Bếp**:
   - **Thu ngân (`/pos`)**: Chạm tối thiểu `44×44px`; nút **`Thanh toán (F9)`** và **`Báo bếp (F10)`** luôn ghim cố định ở đáy giỏ hàng; các chức năng quản trị/chuyển màn hình ít bấm hơn gom vào menu `"Tiện ích ▾"`.
   - **Phục vụ (`/waiter`)**: Tối ưu 1 tay trên điện thoại — thanh tìm món dính đầu màn hình, thanh điều hướng đáy cố định (`Bàn`, `Gọi món`, `Ra món READY`), nút bấm rộng dễ chạm khi đang di chuyển.
   - **Bếp (`/kds`)**: Chữ mã bàn và tên món to rõ (`>= 16–18px`), định danh thời gian SLA 3 mức màu trực diện (`Xanh < 10p`, `Vàng 10–15p`, `Đỏ > 15p`), ẩn bớt control phụ khi vào chế độ nấu.

---

## 3. Kế hoạch Chỉnh sửa Chi tiết Theo Giai đoạn

### Giai đoạn 1: Chuẩn hóa Shell, Tokens & Thành phần Dùng chung
Mục tiêu: Giảm 40–50% chiều cao phần rìa trên toàn bộ khu vực Quản trị (`/admin/*`), đồng thời chuẩn hóa điều hướng, thành phần dùng chung và dọn mã thừa so với KiotViet FnB.

- **`src/app/globals.css`**:
  - Chuẩn hóa lớp bảng gọn (`.kv-table-compact`), mật độ padding mặc định hợp lý (`py-2.5 px-3.5` cho dòng dữ liệu quản trị thay vì quá thưa), màu nền phân tách dịu mắt (`#f4f6f9`), và focus ring nhất quán.
- **`src/components/AppShell.tsx`**:
  - Thu gọn khu vực Hero Header trang (`header`): đổi từ `py-6 sm:py-8` xuống **`py-3 sm:py-3.5`**, tiêu đề `text-xl sm:text-2xl font-bold tracking-tight`, `subtitle` hiển thị 1 dòng gọn (`truncate`) trên cùng hàng hoặc ẩn gọn dưới tiêu đề nhỏ, giữ khối nút `right` luôn nằm **cùng 1 hàng bên phải** trên desktop (`md:flex-nowrap`).
  - Tinh gọn thanh thông báo nổi & POS Launcher giữ đúng layout không overlap ở `1280px` và `1440px`.
  - **Bổ sung điều hướng & launcher còn thiếu** `[Đã có src/components/AppShell.tsx:81-219 — thiếu entry & menu]`:
    - Thêm launcher **`Lễ tân (/reception)`** vào `POS_LAUNCHERS` (`AppShell.tsx:190-219`, cạnh `/pos`, `/waiter`, `/kds`, `/display`) và cập nhật link menu `"Đặt bàn Lễ tân"` (`AppShell.tsx:126`) phân biệt giữa quản trị `/admin/reservations` và màn vận hành `/reception`.
    - Gắn **`/docs`** (`src/app/docs/page.tsx`) vào menu Hỗ trợ `?` / nhóm `Khác` (`NAV_GROUPS` hiện bỏ sót `/docs`) kèm nhóm công cụ hỗ trợ (hướng dẫn sử dụng, kết nối phần cứng/Print Bridge).
    - Bổ sung lộ trình menu trong `NAV_GROUPS` cho các phân hệ KiotViet còn thiếu: **`Sản xuất`** (`/admin/manufacturing`), **`Hóa đơn đầu vào`** (`/admin/purchase-invoices`), **`Phiếu đặt hàng`** (`/admin/orders`), **`Thuế & Kế toán`** (`/admin/tax-declaration`), và nhóm **`Bán Online`** (`Website bán hàng` `/store`, `Zalo Mini App` `/admin/marketing?tab=zma`, `Bán hàng Facebook` `/admin/marketing?tab=facebook`).
    - Mở rộng Menu Tài khoản (`AppShell.tsx:1063-1133`) thành **`Hồ sơ tài khoản (#/Account)`**: chỉnh sửa thông tin cá nhân, đổi mật khẩu, xác thực 2 lớp và danh sách `Các thiết bị đã đăng nhập`.
- **Dọn component chết `src/components/KiotModulePage.tsx`**:
  - `[Component chết tại src/components/KiotModulePage.tsx:308 — 0 imports trong src/]`: Xóa bỏ `src/components/KiotModulePage.tsx` (800–1.185 dòng dư thừa cho `customers`, `purchases`, `purchase-returns`, `stocktakes`, `promotions`, `settings` vì cả 6 phân hệ đã có route trang riêng) sau khi đối chiếu hoàn tất.
- **`src/components/admin/KiotWorkspaceLayout.tsx`**:
  - Thêm chế độ **Compact/Comfortable Density** (mặc định `compact` giúp thấy nhiều dòng dữ liệu hơn trong 1 khung hình).
  - Thu gọn **Filter Sidebar** từ `w-64/72` xuống **`w-56`** với tiêu đề nhóm mảnh, mặc định thu gọn ở màn hình `< 1280px` (nút `Bộ lọc (N)` nổi rõ) để chừa toàn bộ chiều ngang cho bảng.
  - Bổ sung khe `summaryStrip` mảnh (1 thanh chỉ số ngang cao `36–40px` thay thế cho 4 card KPI khổng lồ ở các trang danh mục).
  - **Chuẩn hóa công cụ lọc & bảng theo KiotViet** `[Đã có src/components/admin/KiotWorkspaceLayout.tsx:1-751 — thiếu nút Lọc toàn thời gian & Advanced search chuẩn]`:
    - Chuẩn hóa nút **`Cài đặt cột`** (`usePersistedColumns`: bật/tắt cột, khôi phục mặc định) hiển thị thống nhất trên tất cả bảng danh mục.
    - Bổ sung nút **`Lọc toàn thời gian`** (1-click reset bộ lọc ngày về toàn bộ lịch sử) và nút **`Advanced search`** (mở thanh/popover tìm kiếm đa điều kiện theo mã, ghi chú, đối tác, khoảng ngày/tiền).
- **`src/components/PrintBill.tsx` & Hệ thống Quản lý Mẫu in (`#/PrintTemplates`)**:
  - `[Đã có src/components/PrintBill.tsx:1-1343 — thiếu hệ thống Quản lý mẫu in #/PrintTemplates]`: Kết nối `PrintBill.tsx` với bộ cấu hình **`Quản lý mẫu in`** (`/admin/settings/print-templates` ↔ `#/PrintTemplates`), hỗ trợ cây mẫu in 4 nhóm (`Đơn hàng`: Hóa đơn, Tạm tính, Trả hàng, Phiếu bàn giao ca; `Bar/Bếp`; `Kho hàng`: Nhập hàng, Trả hàng nhập, Chuyển hàng; `Sổ quỹ`: Phiếu thu, Phiếu chi), tab **`Mẫu in K80`** / A4, và nút `Tạo mẫu in` / `Sửa` biến động theo cửa hàng.

### Giai đoạn 2: Tái thiết kế 6 Màn hình Quản trị Cốt lõi & Bổ sung Toàn bộ Phân hệ Back-Office Thiếu
Giữ nguyên **100% đường dẫn URL `/admin/*` hiện có, API backend và quyền RBAC**, đồng thời bổ sung các màn hình, sub-tab, bộ lọc, cột, modal và sửa lỗi wiring đối chiếu từ KiotViet FnB.

#### A. Bổ sung & Tái thiết kế 6 Màn hình Quản trị Cốt lõi Hiện có

1. **`src/app/admin/menu/page.tsx` (`[Đã có — thiếu dropdown loại món, nhóm cha-con, bộ lọc chi tiết, thư viện ghi chú & hiệu lực bảng giá]`)**:
   - Gộp **2 hàng tab** (`Thực đơn món ăn | Ghi chú nhanh` + 4 tab con) thành **1 thanh Segmented Tabs duy nhất 5 mục**: `Thực đơn`, `Topping`, `Định lượng (BOM)`, `Bảng giá & Thuế`, `Ghi chú nhanh`.
   - Bỏ 3 thẻ KPI to và bỏ cấu trúc card lồng bảng biến thể. Thay bằng **`KiotWorkspaceLayout` bảng phẳng 1 tầng**:
     - Cột hiển thị gọn: `Món ăn / SKU chính` (thumbnail `36×36` + tên + mô tả ngắn 1 dòng), `Nhóm · Trạm bếp`, `Biến thể (VD: 2 size)`, `Giá bán (từ ...đ)`, `Tình trạng (Còn hàng / Hết 86)`, `Thao tác`.
     - **Click vào 1 món** → mở **Slide-over Drawer bên phải** chứa 3 tab con sạch sẽ: *Thông tin chung*, *Biến thể / Size & Giá*, *Định lượng BOM & Topping* — chỉnh sửa nhanh ngay trong drawer mà không cần bung cả trăm dòng trên bảng chính.
   - **Bổ sung chi tiết theo KiotViet (`#/Products`, `#/ProductOptions`, `#/PriceBook`)**:
     - Tab `Thực đơn` (`#/Products`): Nút `Món mới` dạng dropdown 4 loại (**`Món`**, **`Topping`**, **`Dịch vụ`**, **`Combo, Buffet`**), nút **`Tạo nhóm món`** (modal `Tên nhóm *`, `Nhóm cha` phân cấp cha-con); Sidebar lọc bổ sung `Loại thực đơn` (`Đồ ăn`/`Đồ uống`/`Dịch vụ`/`Khác`), `Loại món`, `Tồn kho`, `Cho phép bán` (`Tất cả`/`Có`/`Không`), `Thuộc tính` (`Size`), `Vị trí`, `Trạng thái` (`Đang kinh doanh`/`Ngừng kinh doanh`/`Tất cả`).
     - Tab `Ghi chú nhanh` (`#/ProductOptions`): Nút **`Nhóm ghi chú`**, **`Chọn từ thư viện`**, **`Remove tag`**; lọc `Chi nhánh`, `Trạng thái áp dụng` (`Đang áp dụng`/`Không áp dụng`/`Tất cả`), `Nhóm ghi chú`; bảng 2 cột `Nhóm ghi chú` / `Ghi chú`.
     - Tab `Bảng giá & Thuế` (`#/PriceBook`): Nút `Tạo bảng giá`, `Import`, `Tùy chọn`, `Tạo hàng hóa`; Sidebar lọc `Nhóm hàng` & `Giá bán` (`Chọn điều kiện`, `Chọn giá so sánh`); Modal `Tạo bảng giá` có **2 tab (`Thông tin`, `Phạm vi áp dụng`)**, hiệu lực ngày giờ (`dd/MM/yyyy HH:mm` đến `dd/MM/yyyy HH:mm`), trạng thái (`Kích hoạt`/`Chưa áp dụng`), và **`Khung giờ áp dụng`** (chọn giờ, ngày, thứ và tháng áp dụng).
2. **`src/app/admin/invoices/page.tsx` (`[Đã có — thiếu nút Nhận gọi món, Cài đặt cột, Lọc toàn thời gian, Advanced search & 3 bộ lọc]`)**:
   - Chuyển sang `KiotWorkspaceLayout`: bỏ 4 thẻ KPI (thay bằng dải tóm tắt số liệu 1 dòng ngay đầu bảng), đưa bộ lọc Thời gian / Kênh bán / Trạng thái thanh toán / Tìm kiếm vào Sidebar lọc trái, click 1 hóa đơn mở Drawer chi tiết (món đã gọi, thanh toán đa phương thức, hoàn trả, xuất HĐĐT).
   - **Bổ sung theo KiotViet (`#/Invoices`)**: Nút **`Nhận gọi món`**, **`Cài đặt cột`**, **`Lọc toàn thời gian`**, **`Advanced search`**; Sidebar lọc thêm **`Trạng thái giao hàng`**, **`Bảng giá`**, **`Phòng/Bàn`** (`Chọn khu vực`, `Chọn phòng/bàn...`); bảng thêm cột `Thời gian (Giờ đi)`, `Tổng sau giảm giá`.
3. **`src/app/admin/customers/page.tsx` & `src/app/admin/suppliers/page.tsx` (`[Đã có — thiếu Nhóm KH/NCC CRUD, bộ lọc khoảng tiền/ngày/khu vực & tab Thông tin xuất HĐ]`)**:
   - Dùng chung `KiotWorkspaceLayout`: lọc theo Hạng khách / Trạng thái công nợ (Quá hạn, Vượt hạn mức) ở Sidebar trái; bảng phẳng 5 cột chính; mở Drawer bên phải để xem lịch sử đơn/phiếu nhập, thu/trả nợ và gửi nhắc nợ.
   - **Bổ sung cho `/admin/customers` (`#/Customers`)**: **`Nhóm khách hàng`** CRUD (`Tạo mới` + lọc theo nhóm), nút `Advanced search`, Sidebar lọc bổ sung `Ngày tạo`, `Sinh nhật`, `Ngày giao dịch cuối`, `Tổng bán` (`Từ`/`Tới`, `Thời gian`), `Nợ hiện tại` (`Từ`/`Tới`), `Loại khách` (`Tất cả`/`Cá nhân`/`Công ty`), `Giới tính`, `Khu vực` (`Tỉnh/Thành phố`); Modal `Thêm/Sửa khách hàng` tách **2 tab (`Thông tin` & `Thông tin xuất hóa đơn`)** hỗ trợ `Tra cứu mã số thuế`, `CCCD`, `Hộ chiếu`, `Quốc tịch`, `Tên người mua hàng`, `Tên ngân hàng`, `Số tài khoản`, địa chỉ 3 cấp (`Tỉnh/TP`, `Quận/Huyện`, `Phường/Xã`).
   - **Bổ sung cho `/admin/suppliers` (`#/Suppliers`)**: **`Nhóm NCC`** CRUD (`Tạo mới` + lọc nhóm), Sidebar lọc `Tổng mua` (`Từ`/`Tới`, `Thời gian`), `Nợ hiện tại` (`Từ`/`Tới`), `Trạng thái`; Modal `Thêm nhà cung cấp` bổ sung **`CCCD`**, địa chỉ 3 cấp (`Tỉnh/Thành phố`, `Quận/Huyện`, `Phường/Xã`), và cụm **`Thông tin xuất hóa đơn`** (`Mã số thuế`, `Công ty`).
4. **`src/app/admin/inventory/page.tsx` (`[Đã có — thiếu phân nhóm NVL/CCDC/Món bán, ImportExcelModal, Tạo nhóm hàng cha-con, Định mức tồn & lọc Thương hiệu/Vị trí]`)**:
   - Bỏ bớt khung bọc thừa; thống nhất tab `Tồn kho tổng hợp` và `Lô hàng FEFO` trong thanh công cụ gọn; tô màu trực tiếp cột số ngày còn lại (`HSD`) và nút `Điều chỉnh / Nhập thêm` ngay trên dòng hoặc Drawer.
   - **Bổ sung theo KiotViet (`#/WareHouse`)**: Dropdown `Thêm mới` 4 loại (`Nguyên vật liệu`, `Công cụ dụng cụ`, `Món`, `Topping`), gắn **`ImportExcelModal`** (`src/components/admin/ImportExcelModal.tsx`), Modal **`Tạo nhóm hàng`** cha-con với radio **`Món bán` / `Nguyên vật liệu` / `Công cụ dụng cụ`**, lọc `Nhóm quản lý`, `Thương hiệu`, `Thuộc tính (Size)`, `Vị trí`, cột `Định mức tồn`.
5. **`src/app/admin/tables/page.tsx` (`[Đã có — thiếu Modal Thêm khu vực CRUD, cột Số thứ tự, Tải tất cả mã QR & onboarding Gọi món qua mã QR]`)**:
   - Loại bỏ cột form *"Thêm phòng/bàn mới"* chiếm cố định `340px` bên trái màn hình; chuyển thành nút **`+ Thêm bàn`** mở Modal/Drawer để lưới/bảng phòng bàn hiển thị thoáng 100% chiều rộng theo khu vực (`Tầng 1`, `Tầng 2`, `VIP`).
   - **Bổ sung theo KiotViet (`#/TableAndRoom`, `#/E-Menu`)**: Nút `Tạo khu vực` + **Modal `Thêm khu vực`** CRUD (`Tên khu vực`, `Ghi chú`), cột **`Số thứ tự`**, nút **`Tải tất cả mã QR`** hàng loạt, `Advanced search`, và banner/link dẫn tới trang cấu hình **`Gọi món qua mã QR`** (`/admin/e-menu` ↔ `#/E-Menu`).
6. **`src/app/admin/page.tsx` & `src/components/DashboardMetrics.tsx` (`[Đã có — thiếu khối Hiệu quả thực đơn, biểu đồ Lượng khách hàng & 3 chip Tình trạng hủy món]`)**:
   - Hàng 1 giữ **4 KPI cốt lõi** rõ ràng, dễ đọc trong 2 giây (`Doanh thu thuần`, `Giảm giá & Trả hàng`, `Số đơn & TB/đơn`, `Phủ bàn realtime` kèm `Số khách/đơn` và `Khách đang phục vụ`).
   - Hàng KPI phụ thứ 2 thu gọn thành **1 thanh chỉ số ngang mảnh (Compact Health Strip)** nằm ngay dưới Row 1 thay cho 5 thẻ card to gần bằng hàng chính — giúp Biểu đồ Doanh thu và Top món bán chạy đẩy lên cao hơn, xem được trọn vẹn ngay trên màn hình laptop `1366×768` / `1440×900` không cần cuộn quá sâu.
   - **Bổ sung theo KiotViet (`#/DashBoard`)**: Bộ lọc chi nhánh ngay đầu trang (`Tất cả chi nhánh`), biểu đồ **`Lượng khách hàng`** (tab `Theo giờ` | `Theo ngày` | `Theo thứ`), khối **`Hiệu quả thực đơn`** (tab `Theo nhóm` | `Theo loại`, chỉ số `Giá trị trung bình/món`, `Giá trị trung bình/đồ ăn`, `Giá trị trung bình/đồ uống`, biểu đồ `Nhóm món`, dropdown `Chi tiết từng nhóm món`), và 3 chip **`Tình trạng hủy món`** (`Hủy sau báo bếp`, `Hủy sau tạm tính`, `Hủy khi kiểm đồ`).

#### B. Bổ sung Các Phân hệ Back-Office Chưa có Route/Component

1. **`Sản xuất hàng hóa` (`/admin/manufacturing` ↔ `#/Manufacturing`) — `[Chưa có route/component]`**:
   - Dùng `KiotWorkspaceLayout`: nút `Advanced search`, `Sản xuất` (tạo phiếu pha chế/sản xuất từ định lượng BOM trừ NVL, cộng tồn thành phẩm), `Xuất file`, `Lọc toàn thời gian`; Sidebar lọc `Chi nhánh`, `Thời gian`, `Trạng thái` (`Phiếu tạm`, `Hoàn thành`, `Đã hủy`); bảng cột `Mã sản xuất`, `Thời gian`, `Mã hàng`, `Tên hàng`, `Số lượng`, `Trạng thái`.
2. **`Hóa đơn đầu vào` (`/admin/purchase-invoices` ↔ `#/PurchaseInvoice`) — `[Chưa có route/component]`**:
   - Màn hình kết nối Cơ quan Thuế đồng bộ hóa đơn đầu vào (`Chưa có kết nối với Cơ quan Thuế`, nút `Kết nối ngay`), danh sách hóa đơn XML đầu vào và nút chuyển nhanh thành Phiếu nhập hàng (`/admin/purchases`).
3. **`Phiếu đặt hàng` (`/admin/orders` ↔ `#/Orders`, `#/OrdersAsEmail`) — `[Chưa có route/component]`**:
   - Dùng `KiotWorkspaceLayout`: Sidebar lọc `Theo mã phiếu đặt`, `Theo mã, tên hàng`, `Theo mã, tên, điện thoại KH`, `Mở rộng`, `Thời gian`, `Trạng thái` (`Phiếu tạm`, `Đang giao hàng`, `Hoàn thành`, `Đã hủy`, `Đã thanh toán`), `Thời gian giao`, `Số bản ghi`; bảng 19 cột đầy đủ (mã đặt hàng, thời gian, cập nhật, KH, SĐT, địa chỉ 3 cấp, ngày sinh, chi nhánh, người nhận/tạo, ghi chú, tiền hàng, giảm giá, cần trả/đã trả, giờ giao, trạng thái); Drawer chi tiết có đủ nút **`Cập nhật`**, **`Trả hàng`**, **`In`**, **`Hủy`**, **`Xóa`**, **`Xuất ra file`**.
4. **`Xuất hủy` tách riêng khỏi Trả hàng nhập (`/admin/damage-items` ↔ `#/DamageItems`) — `[Đã có gộp WASTE trong /admin/purchase-returns — thiếu màn hình tách riêng chuẩn KiotViet]`**:
   - Tách nghiệp vụ `WASTE` thành route/tab độc lập `/admin/damage-items` với `KiotWorkspaceLayout`: nút `Advanced search`, `Xuất huỷ`, `Xuất file`, `Tùy chọn`, `Lọc toàn thời gian`; lọc `Chi nhánh`, `Thời gian`, `Trạng thái` (`Phiếu tạm`, `Hoàn thành`, `Đã hủy`); bảng 7 cột (`Mã xuất hủy`, `Thời gian`, `Chi nhánh`, `Người tạo`, `Tổng giá trị`, `Ghi chú`, `Trạng thái`).
5. **`Gọi món qua mã QR` cấu hình (`/admin/e-menu` ↔ `#/E-Menu`) — `[Đã có /order/[qrToken] cho khách — thiếu trang onboarding & cấu hình Back-Office]`**:
   - Màn hình onboarding 4 lợi ích (`Tiết kiệm nhân sự`, `Phục vụ nhanh`, `Tăng doanh thu`, `Quản lý linh hoạt`) + nút `Thiết lập ngay`, và bảng điều khiển bật/tắt tự động duyệt đơn QR, tùy biến banner/ngôn ngữ hiển thị trên `/order/[qrToken]`.
6. **`Thiết lập nhân viên` (`/admin/staff/settings` ↔ `#/EmployerSetting`) — `[Chưa có route/component]`**:
   - Tổ chức 5 tab theo chuẩn KiotViet (`TS-SETTING-MANAGEMENT-1`):
     - `Khởi tạo`: Checklist 5 bước (`1. Thêm nhân viên`, `2. Thiết lập chế độ chấm công`, `3. Hình thức chấm công`, `4. Thiết lập lương`, `5. Thiết lập bảng lương`).
     - `Chấm công`: CRUD `Danh sách ca làm việc` (`Thêm ca làm việc`, bảng `STT`, `Ca làm việc`, `Thời gian`, `Tổng giờ làm việc`, `Hoạt động`, `Thao tác`).
     - `Tính lương`: `Ngày tính lương`, `Cách tính lương theo giờ thực tế / theo ca`, toggle `Tự động tạo / cập nhật bảng tính lương`, `Mẫu lương`, `Danh mục phụ cấp` (`Thêm phụ cấp`), `Danh mục giảm trừ` (`Thêm giảm trừ`), `Thuế TNCN cho nhân viên`, `Bảo hiểm xã hội nhân viên`.
     - `Ngày làm & Nghỉ`: `Ngày làm việc` theo chi nhánh & `Ngày lễ, tết` (`Thêm kỳ lễ tết`).
     - `Tiện ích`: `Zalo mini app` & `Cài đặt máy chấm công vân tay` (2 bước tải kết nối & ghép máy).
7. **`Thuế & Kế toán Hộ Kinh Doanh` (`/admin/tax-declaration` ↔ `#/TaxDeclaration`) — `[Chưa có route/component — /admin/invoices mới có tab Thuế/Kế toán sơ bộ]`**:
   - Màn hình onboarding & kê khai dành riêng cho Hộ Kinh Doanh (`Sổ kế toán`, `Tờ khai thuế` mẫu 01/CNKD, nút `Tạo hồ sơ kê khai thuế`, xuất sổ doanh thu/chi phí theo thông tư HKD).
8. **`Kết nối Thanh toán QR đa ngân hàng` (`/admin/payment` ↔ `#/payment`) — `[Chưa có trang kết nối đa ngân hàng — mới có thông tin bank thủ công trong /admin/settings]`**:
   - Màn hình đăng ký nhận biến động số dư QR tự động cho 8 ngân hàng (`Techcombank`, `VIB`, `BIDV`, `VietinBank`, `Vietcombank`, `MB Bank`, `VPBank`, `Sacombank`), `VietQR Pay`, `VietQR Global`, ví điện tử (`MoMo`, `Zalopay`), kèm nút `Xem hướng dẫn`, `Xem video`, `Đăng ký`, `Kết nối`.

#### C. Sửa lỗi Wiring & Bổ sung Chi tiết Cho Các Trang `/admin/*` Khác

- **`/admin/internal-use` (`[Lỗi wiring tại src/app/admin/internal-use/page.tsx:157-176 & src/app/api/admin/inventory/route.ts:214-223]`)**:
  - **Sửa lỗi dropdown nguyên liệu bị rỗng**: đổi `internal-use/page.tsx:157-176` từ đọc `invData.materials` sang map đúng response `{ items: [{ id, ingredient, stockQuantity, stockBatches }], summary }` của `/api/admin/inventory`.
  - Bổ sung bộ lọc `Người tạo`, `Người xuất dùng nội bộ`, `Người nhận`, `Chi nhánh`, cùng nút `Advanced search`, `Tùy chọn`, `Lọc toàn thời gian` và các cột `Người xuất`, `Người tạo`, `Người nhận`.
- **`/admin/e-invoices` (`[Lỗi wiring tại src/app/admin/e-invoices/page.tsx:130,352-418 & src/app/api/admin/e-invoices/route.ts:77-99]`)**:
  - **Sửa thiếu UI phát hành hàng loạt & xem trước XML NĐ 123**: nâng cấp UI chọn nhiều đơn `orderIds[]` (tối đa 50 đơn thay cho chỉ 1 `selectedOrderId`), bổ sung trả `payloadXml` (hoặc endpoint chi tiết) để mở modal xem trước XML Chuẩn NĐ 123 / TT 78 trên giao diện.
  - Bổ sung thanh wizard onboarding 4 bước theo `einvoiceapp` (`1. Khai báo thông tin đơn vị`, `2. Cài đặt chữ ký số`, `3. Lập tờ khai đăng ký sử dụng HĐĐT`, `4. Thiết lập mẫu hóa đơn`).
- **`/admin/purchases` (`[Đã có src/app/admin/purchases/page.tsx — thiếu Nhập hàng ngay, lọc Chi phí nhập hàng & Advanced search]`)**:
  - Thêm nút **`Nhập hàng ngay`**, `Advanced search`, và Sidebar lọc **`Chi phí nhập hàng`** (`Chọn loại chi phí nhập hàng...`).
- **`/admin/purchase-returns` (`[Đã có src/app/admin/purchase-returns/page.tsx — thiếu 4 cột tài chính, Cài đặt cột & Lọc toàn thời gian]`)**:
  - Bổ sung cột **`VAT hoàn hàng`**, **`Giảm giá`**, **`NCC cần trả`**, **`NCC đã trả`**, cùng `Cài đặt cột`, `Advanced search`, `Lọc toàn thời gian`.
- **`/admin/stocktakes` (`[Đã có src/app/admin/stocktakes/page.tsx — thiếu 3 cột kiểm đếm & Advanced search]`)**:
  - Bổ sung cột **`Ngày cân bằng`**, **`SL lệch tăng`**, **`SL lệch giảm`** và nút `Advanced search`.
- **`/admin/returns` (`[Đã có src/app/admin/returns/page.tsx — thiếu lọc Phòng/Bàn, Lọc toàn thời gian & Advanced search]`)**:
  - Bổ sung bộ lọc **`Phòng/Bàn`** trong Sidebar trái, cùng nút `Lọc toàn thời gian` và `Advanced search`.
- **`/admin/delivery-partners` (`[Đã có src/app/admin/delivery-partners/page.tsx — thiếu Nhóm ĐTGH, Import & lọc khoảng tiền]`)**:
  - Bổ sung **`Nhóm ĐTGH`** (`Tạo mới`), gắn **`ImportExcelModal`**, và bộ lọc khoảng **`Tổng phí giao hàng`** (`Từ`/`Tới`, `Thời gian`) & **`Nợ hiện tại`** (`Từ`/`Tới`).
- **`/admin/cashflow` (`[Đã có src/app/admin/cashflow/page.tsx — thiếu lọc Quỹ tiền 4 loại, KPI Quỹ đầu kỳ, lọc Hạch toán KQKD & 2 nút Phiếu thu/Phiếu chi]`)**:
  - Chuyển sang `KiotWorkspaceLayout`: thêm KPI **`Quỹ đầu kỳ`** (đủ 4 chỉ số `Quỹ đầu kỳ`, `Tổng thu`, `Tổng chi`, `Tồn quỹ`), Sidebar lọc **`Quỹ tiền`** 4 loại (`Tổng quỹ`, `Tiền mặt`, `Tài khoản ngân hàng`, `Ví điện tử`), checkbox/radio **`Hạch toán kết quả kinh doanh`** (`Tất cả`, `Có`, `Không`), tách 2 nút **`Phiếu thu`** / **`Phiếu chi`**, `Cài đặt cột`, `Lọc toàn thời gian`, `Advanced search`.
- **`/admin/settings` & Các trang Cấu hình Quản trị (`[Đã có /admin/settings & /admin/settings/printers — thiếu cấu trúc 6 nhóm #/PosParameter và 6 màn hình/modal cấu hình phụ]`)**:
  - Tái cấu trúc `/admin/settings` theo **6 nhóm sidebar, 20 mục chuẩn `#/PosParameter`** kèm ô `Tìm kiếm thiết lập`:
    1. **Quản lý**: `Thực đơn & Kho hàng` (`Thực đơn đa ngôn ngữ`, `Tag món`, `Đơn vị tính`, `Thuộc tính`, `Giá vốn cố định/trung bình`, `Sản xuất hàng hóa`, `Quản lý chi phí nhập hàng` → `#/ExpensesOther`), `Đơn hàng` (`Giao dịch khi hết tồn kho`, `Hết món tạm thời`, `Tạo món nhanh khi bán hàng`, `Thay đổi thời gian giao dịch` cho 9 loại chứng từ, `Làm tròn thời gian dịch vụ tính giờ theo block`, `Số liên in hóa đơn/tạm tính`, `In tạm tính`, `Trả món cho khách`, `Quản lý thu khác` → `#/Surcharge`, `Xuất file VNPT-EINVOICE`), `Bar/Bếp` (`Khu vực chế biến/tem nhãn` → `#/ProcessingSector`, `Quản lý lý do hủy món` → `#/CancelDishReason`), `Đặt bàn` (`Nhắc lịch khách đến trước [X] giờ`), `Khách hàng` (`Tích điểm`, `Khuyến mại`), `Báo cáo` (`Khung giờ tính doanh thu`, `Kết ca`).
    2. **Thuế & Kế toán**: `Hóa đơn đầu vào` (`Thêm kết nối`), `Hóa đơn điện tử`, `Mẫu in` (`/admin/settings/print-templates` ↔ `#/PrintTemplates`).
    3. **Tiện ích**: `Thanh toán mã QR` (`Tích hợp VietQR`), `Giao hàng` (`Quản lý giao hàng`), `Gửi Zalo` (`Thiết lập ZNS`).
    4. **Cửa hàng**: `Thông tin cửa hàng` (`Chỉnh sửa`, ảnh đại diện, địa chỉ 3 cấp, hạn dùng), `Quản lý người dùng` (`/admin/staff` + `/admin/staff/roles` ↔ `#/Users`), `Quản lý chi nhánh` (`/admin/branches` ↔ `#/Branches` 2 tab `Thông tin` | `Người dùng`).
    5. **Dữ liệu**: **`Khóa sổ theo ngày`** (`#period-lock` — `[Chưa có UI toggle khóa sổ]`), `Lịch sử thao tác` (`/admin/audit` ↔ `#/AuditTrail`), **`Xóa dữ liệu dùng thử`** (`#trial-data-deletion` — `[Chưa có modal xác nhận xóa dữ liệu mẫu]`).
    6. **Thiết bị**: **`Màn hình phụ`** (`#secondary-display` — upload tối đa 9 ảnh chờ `1280×730px` & 9 ảnh thanh toán `600×680px`), **`Cân điện tử`** (`#electronic-scale` — toggle bật/tắt đọc trọng lượng).
  - Bổ sung các trang/modal cấu hình phụ: **`Quản lý thu khác`** (`#/Surcharge`), **`Chi phí nhập hàng`** (`#/ExpensesOther`), **`Lý do hủy món`** (`#/CancelDishReason` CRUD + tìm `Theo lý do` + 6 lý do mặc định), **`Khu vực chế biến`** (`#/ProcessingSector` gắn với `/admin/settings/printers`), **`Mẫu in`** (`#/PrintTemplates`), và **`Hồ sơ tài khoản & Thiết bị đăng nhập`** (`#/Account`).

---

### Giai đoạn 3: Tinh gọn Tốc độ Cao cho Quầy Thu ngân (`/pos`), Lễ tân (`/reception`), Phục vụ (`/waiter`), Bếp (`/kds`) & Màn hình phụ (`/display`)
Mục tiêu: Giảm thao tác chạm sai, giữ mắt thu ngân tập trung vào đơn đang tính tiền, đồng thời bổ sung hoàn chỉnh màn hình Lễ tân độc lập và các chức năng quầy/bếp còn thiếu so với KiotViet FnB.

1. **Màn hình Lễ tân Độc lập (`/reception` ↔ `/pos/#/reception`) — `[Chưa có route vận hành riêng]`**:
   - **Hiện trạng & Điểm sửa điều hướng**: `PosTopBar.tsx:300-309` và `AppShell.tsx:126` hiện đang trỏ link `"Lễ tân"` về `/admin/reservations` (bị khóa `ADMIN`/`MANAGER` tại `src/app/admin/layout.tsx:19-23` và `src/proxy.ts:90-98`), khiến nhân viên lễ tân/thu ngân/phục vụ không mở được màn hình Lễ tân độc lập ngoài `ReservationDrawer` (`F1`) trong `/pos`. Cần tạo route vận hành riêng **`src/app/reception/page.tsx`** (`RBAC`: `reception.read`/`reservation.write`, không khóa `ADMIN`/`MANAGER`) và trỏ nút `"Lễ tân"` trên `PosTopBar` + `POS_LAUNCHERS` về `/reception`.
   - **Header & Chuyển Tab**: Tiêu đề `Đặt bàn`, chuyển tab **`Theo lịch`** | **`Theo danh sách`**, chọn chi nhánh, menu tài khoản chuyển nhanh (`Thu ngân /pos`, `Phục vụ /waiter`, `Nhà bếp /kds`, `Quản lý /admin`, `Đăng xuất`).
   - **Tab 1 — `Theo lịch` (FullCalendar Timeline)**:
     - Sidebar trái: Mini-calendar chọn ngày (`Tháng/Năm`, `Previous`/`Next`, `Hôm nay`), bộ lọc `Phòng/Bàn`, danh sách chờ **`Chờ xếp bàn`** (kéo-thả hoặc click gán nhanh vào bàn trống).
     - Thanh công cụ chính: ô `Tìm theo khách đặt`, 4 checkbox lọc trạng thái (**`Đã xếp bàn`**, **`Đã nhận bàn`**, **`Quá giờ / Không đến`**, **`Đã hủy`**), nút chuyển chế độ lịch **`Ngày | Tuần | Tháng`**, nút **`Xuất file`**, nút chính **`Đặt bàn (F1)`**.
     - Lưới lịch chính: cột `PHÒNG/BÀN` theo trục giờ đầy đủ **`00:00` → `23:00`** (nâng cấp từ khung `09:00–22:00` hiện tại của `/admin/reservations`).
   - **Tab 2 — `Theo danh sách`**:
     - Sidebar trái: `Tìm kiếm`, `Thời gian đặt` (`Toàn thời gian`, `Lựa chọn khác`), `Phòng/Bàn`, `Lựa chọn hiển thị` (**`Lượt khách quá giờ`**, **`Lượt khách sắp đến`**), `Số bản ghi` (15/30/50).
     - Thanh công cụ & Bảng: 4 checkbox trạng thái (`Chờ xếp bàn`, `Đã xếp bàn`, `Đã nhận bàn`, `Đã hủy`), nút `Xuất file`, `Đặt bàn (F1)`, bảng 8 cột (`Mã đặt bàn`, `Giờ đến`, `Khách hàng`, `Điện thoại`, `Số khách`, `Phòng/bàn`, `Trạng thái`, `Ghi chú`) kèm thao tác nhanh (`Xếp bàn`, `Nhận bàn`, `Gửi nhắc`, `Hủy/Hoàn cọc`).
   - **Modal `Thêm mới đặt bàn` (`Đặt bàn F1`)**:
     - Trường đầy đủ: `Tên khách hàng *` (`Tìm khách hàng F4` + nút **`Tạo khách hàng mới`** inline), `Số điện thoại *`, `Giờ đến`, **`Số lượng khách` (`Người lớn`, `Trẻ em`)**, **`Thời lượng (Giờ)`**, `Phòng/Bàn` (`Chờ xếp bàn` + nút **`Xem bàn trống`**), **`Tiền đặt cọc`** + phương thức (`Tiền mặt`/`Chuyển khoản`/`Thẻ`), **`Món đặt trước`** + nút `Thêm món`, `Mã đặt bàn` (tự động), `Ghi chú`.
     - Nút hành động modal: `Đóng`, **`Lưu & In`**, **`Lưu`**, `Bỏ qua`.
2. **`src/components/pos/PosTopBar.tsx` (`[Đã có — thiếu nút F6, chuông, Thiết lập máy in, 6 modal Menu Drawer & sửa link Lễ tân]`)**:
   - Rút gọn thanh trên còn **5 cụm thiết yếu luôn hiện chữ rõ ràng**:
     1. Brand + Bộ chọn Chi nhánh
     2. Chế độ bán (`Tại bàn` | `Mang đi` | `Giao hàng`)
     3. Pill **Trạng thái Ca (`Ca đang mở` / `Mở ca`)**
     4. Nút **Cảnh báo QR / Gọi bàn** (chỉ nhấp nháy khi > 0) + Trạng thái `Online/Offline`
     5. Cụm **Tài khoản** + **1 nút dropdown `Mở rộng ▾`** gom các liên kết/công cụ ít bấm liên tục (`Lịch đặt bàn`, `Báo cáo cuối ngày`, `Màn hình khách`, `Đi tới Phục vụ / Bếp / Lễ tân` — sửa link Lễ tân từ `/admin/reservations` sang **`/reception`**, `Phím tắt ?`).
   - Thanh Tab Đơn (`HĐ 1`, `HĐ 2`, `+ Thêm đơn`) làm rõ active tab với nền trắng sắc nét và nút đóng tab dễ bấm.
   - **Bổ sung nút TopBar & 6 Modal còn thiếu trong Menu Drawer POS (`a.list-bar`)**:
     - Trên TopBar: nút chuyển chế độ nhập số lượng nhanh/thường (**`F6`**), nút **bật/tắt chuông** cảnh báo âm thanh, và nút mở nhanh **`Thiết lập máy in`**.
     - Modal **`Lập phiếu thu`** (trong Menu Drawer): tìm `Thu từ khách (F4)`, phương thức, số tiền, thời gian, `Nợ sau`, bảng hóa đơn công nợ (`Mã HĐ`, `Thời gian`, `Giá trị`, `Đã thu trước`, `Còn cần thu`, `Tiền thu`), checkbox **`Cộng vào tài khoản khách hàng`**, nút `Tạo phiếu thu`, **`Tạo phiếu thu & In`**, `Bỏ qua`.
     - Modal **`Chọn hóa đơn trả hàng`**: lọc mã hóa đơn, `Từ ngày`/`Đến ngày`, `Phòng/bàn`, bảng 6 cột + nút **`Trả nhanh`** tại quầy.
     - Modal **`Thiết lập giá`**: chọn bảng giá, tìm mã/tên hàng, lọc nhóm hàng, bảng sửa trực tiếp `Giá bán mới` + nút `Cập nhật`.
     - Modal **`Món có sẵn trong đơn`**: cấu hình danh sách món mặc định tự thêm khi mở đơn mới (VD: khăn lạnh, trà đá), nhập số lượng + `Lưu lại`.
     - Modal **`Cài đặt chung` (`Tùy chọn hiển thị` tại quầy)**: 3 nhóm checkbox theo KiotViet (`PHÒNG BÀN`: hiển thị bàn Mang về, quay về phòng bàn sau thanh toán, hiện tên khách trên bàn, loại ghi chú bàn/đơn, nhận thông báo QR; `THỰC ĐƠN`: sắp xếp A-Z, hiện nhóm con, gộp hàng liên quan, hiện thành phần combo, tự bật popup topping khi thêm món; `THANH TOÁN`: tự điền tiền khách trả, tự động thanh toán khi CK thành công, đọc số tiền qua loa, thông báo nhận tiền ngoài đơn, PTTT mặc định, giảm giá VND/%, báo bếp khi thanh toán).
     - Modal **`Đổi mật khẩu`** tại quầy POS.
3. **`src/components/pos/TableFloorPanel.tsx` (`[Đã có — thiếu checkbox Mở thực đơn khi chọn bàn]`)**:
   - Thẻ bàn gọn tối đa 3 thông tin: **Tên bàn**, **Trạng thái / Thời gian ngồi (hoặc đồng hồ tính giờ)**, **Tổng tiền tạm tính**.
   - Quy ước màu nền đồng nhất: Trống (nền trắng viền xám mảnh), Đang ngồi (nền xanh dương nhạt + viền xanh `#0066cc`), Chờ duyệt QR / Gọi thanh toán (nền hổ phách + chấm thông báo góc trên).
   - Bổ sung checkbox **`Mở thực đơn khi chọn bàn`** (lưu preference tại quầy).
4. **`src/components/pos/MenuCatalogPanel.tsx` (`[Đã có — thiếu nút sắp xếp thứ tự hàng hóa & Ẩn tìm kiếm]`)**:
   - Nút chuyển nhanh giữa dạng **Lưới thẻ gọn (3–4 cột)** và **Danh sách 1 dòng** (dành cho quán nhiều món/máy màn nhỏ).
   - Loại bỏ nhãn dư trên thẻ món, chỉ giữ: **Tên món + Giá bán** nổi bật, chấm tròn xanh/đỏ trạng thái món 86, và badge số lượng đang có trong giỏ hàng ở góc trên phải.
   - Bổ sung nút **`Thay đổi thứ tự sắp xếp hàng hóa`** (A-Z / bán chạy / tùy chỉnh) và nút **`Ẩn tìm kiếm`** giúp nới rộng lưới món trên màn nhỏ.
5. **`src/components/pos/OrderCartPanel.tsx`, `src/app/pos/page.tsx` & `src/components/pos/ShortcutHelpModal.tsx` (`[Đã có — thiếu Tạo khách hàng mới inline 2 tab, Lịch sử báo bếp & 5 phím tắt]`)**:
   - Thu gọn từng dòng món về **tối đa 2 dòng** (Dòng 1: Tên món · Nút `- / SL / +` · Thành tiền; Dòng 2: Topping/Ghi chú ngắn gọn + Badge trạng thái bếp 1 chữ màu + nút Timer inline nếu là món tính giờ; nút Tạm giữ/Hủy món/Lặp món chuyển vào popover nhỏ khi bấm vào tên món hoặc icon `⋯`).
   - **Ghim cứng chân giỏ hàng (Sticky Footer)**:
     - 1 dòng chọn Khách hàng + Mã giảm giá/Voucher dạng pill bấm mở nhanh.
     - Khối tóm tắt 1 dòng (`Tạm tính · Giảm · VAT`) + con số **Khách cần trả** cỡ lớn.
     - 2 nút hành động chính cạnh nhau (`Báo bếp F10` màu trung tính đậm + `Thanh toán F9` màu xanh `#0066cc` nổi bật nhất, cao `48px`), cùng nút `⋯` chứa `In tạm tính`, `Tách/Gộp/Chuyển bàn`, `Hủy đơn`.
   - **Bổ sung theo KiotViet**:
     - Nút **`Tạo khách hàng mới`** ngay cạnh `Tìm khách hàng (F4)` mở modal **2 tab (`Thông tin`, `Thông tin xuất hóa đơn`)** đầy đủ địa chỉ 3 cấp và MST.
     - Drawer **`Lịch sử báo bếp`** (theo dõi chi tiết từng lần gửi bếp/bar của đơn hiện tại).
     - Bổ sung **5 phím tắt còn thiếu** vào `usePosWorkspace` & `ShortcutHelpModal.tsx`: **`F6`** (đổi chế độ nhập SL), **`F8`** (focus ô khách thanh toán), **`Home`** (quét mã vạch cân điện tử), **`Ctrl + Alt`** (bật/tắt chế độ in tự động), **`Alt + 1`** (in tạm tính nhanh).
6. **`src/components/waiter/*` (`/waiter`) (`[Đã có — giữ ưu thế riêng của POS_MANAGEMENT vì web bundle KiotViet không có /pos/#/waiter]`)**:
   - Đảm bảo mọi nút chọn bàn, `+1` món, `Gửi bếp`, `Đã ra món` có kích thước tối thiểu **`44×44px`**.
   - Thanh tìm kiếm nhanh dính ngay dưới header; nút chuyển sang tab `Bưng món (READY)` hiển thị badge số món đỏ nổi bật ở thanh tab dưới cùng.
7. **`src/app/kds/page.tsx` (`[Đã có — thiếu tab Ưu tiên, tìm hàng hóa, lọc nhóm hàng, modal Cài đặt bếp & bảng Báo hết/Báo còn món]`)**:
   - Tăng tương phản phiếu bếp trên nền sạch (`slate-50`), tiêu đề số bàn + thời gian chờ to (`text-lg font-black`), món ăn dễ đọc (`text-base font-bold`), phân tầng 3 màu thời gian SLA rõ ràng, gom bộ lọc trạm `Tất cả | Bếp nóng | Bếp lạnh | Bar` gọn 1 hàng không tràn.
   - **Bổ sung theo KiotViet (`#/kitchen`)**:
     - Tab sắp xếp **`Ưu tiên`** (xếp phiếu theo SLA/ưu tiên phục vụ bên cạnh `Theo món` & `Theo phòng/bàn`).
     - Ô tìm kiếm **`Tìm hàng hóa`** trên header bếp và drawer **`Lọc theo nhóm hàng`** (tìm nhóm hàng + chọn nhiều nhóm + `Xong`/`Bỏ qua`).
     - Modal **`Cài đặt` nhà bếp**: `Hiển thị thành phần của hàng combo`, `Danh sách hàng hóa không hiển thị trên bếp`, `Sắp xếp danh sách chờ cung ứng theo` (`Phòng bàn` / `Thời gian`).
     - Nâng cấp drawer `Báo hết món` thành modal **`Báo hết / Báo còn món`** dạng bảng (`Loại thông báo`, `Tên hàng`, `Phạm vi thông báo`, `Ngày gửi`) + nút `Thêm thông báo`.
8. **`src/app/display/page.tsx` (`[Lỗi wiring/stub tại src/app/display/page.tsx:45-56 — hardcode PROMO_HIGHLIGHTS & thiếu cấu hình ảnh idle/payment]`)**:
   - Gỡ bỏ hằng số hardcode `PROMO_HIGHLIGHTS` (`WELCOME10`, `GIAM50K` tại `src/app/display/page.tsx:45-56`), nối dữ liệu thật từ `/api/admin/promotions` (lọc chương trình đang kích hoạt của chi nhánh).
   - Nối cấu hình ảnh từ `#/PosParameter#secondary-display`: slideshow **`Màn hình chờ`** (tối đa 9 ảnh `1280×730`) ở trạng thái `IDLE`, và slideshow **`Màn hình đơn hàng & thanh toán`** (tối đa 9 ảnh `600×680` cạnh bảng `TÊN MÓN / SỐ LƯỢNG / THÀNH TIỀN`) ở trạng thái `CART`/`PAYMENT`.

---

### Giai đoạn 4: Làm gọn Storefront Online (`/store`), Báo cáo, Marketing/Online & Bộ Nhân sự Pro Suite
1. **`src/app/store/[branchSlug]/page.tsx` (`[Đã có — tối ưu hiển thị & liên kết với kênh Bán Online]`)**:
   - Với món **chưa có ảnh (`imageUrl === null`)**, không render khung vuông xám lớn gây trống màn hình như hiện tại; tự động dùng layout **card ngang gọn nhẹ** (icon/monogram `56×56px` bên trái + Tên/Mô tả/Giá/`+ Chọn` bên phải), giúp hiển thị nhiều gấp đôi số món trong 1 màn hình.
   - Trên mobile (`< md`), ghim thanh **Xem giỏ hàng · Tổng tiền** cố định ở đáy màn hình.
2. **`src/app/admin/reports/page.tsx` & `forecasts/page.tsx` (`[Đã có — thiếu tách đủ 8 nhóm báo cáo chuẩn KiotViet & kiểu hiển thị dọc/ngang]`)**:
   - Áp dụng đồng bộ bảng gọn (`text-xs/sm tabular-nums`), giảm padding thừa ở thẻ tóm tắt và bỏ lặp lại mô tả dài trong từng bảng.
   - **Bổ sung đầy đủ 8 nhóm báo cáo chuẩn KiotViet + BI** với thanh lọc trái thống nhất (`Kiểu hiển thị`: `Biểu đồ`/`Báo cáo dọc`/`Báo cáo ngang`, `Mối quan tâm`, `Chi nhánh`, `Thời gian`):
     - `Cuối ngày`: chuyển `Báo cáo dọc` / `Báo cáo ngang`; lọc Khách hàng, Người nhận đơn, Người tạo, PTTT, Giao hàng (`Có`/`Không`), Phòng/Bàn; bổ sung cột `Thu khác`, `Phí trả hàng`, `Phòng/Bàn`, `Thuế`.
     - `Bán hàng`, `Hàng hóa` (lọc Loại thực đơn/Loại món/Thuộc tính/Nhóm hàng/Phòng bàn), `Khách hàng` (`Bán hàng` | `Công nợ` | `Hàng bán theo khách`), `Nhà cung cấp` (`Nhập hàng` | `Công nợ` | `Hàng bán theo NCC`), `Nhân viên` (`Bán hàng` | `Lợi nhuận` | `Hàng bán theo nhân viên`), `Kênh bán hàng` (`Bán hàng` | `Lợi nhuận` | `Hàng bán theo kênh`), `Tài chính` (lọc theo `Năm`, hiển thị theo `Tháng` / `Quý` / `Năm`), và các khối `BI` (`#/SaleBIReport`, `#/ProductBIReport` tích hợp cùng `forecasts`).
3. **`src/app/admin/promotions/page.tsx` (`[Đã có — thiếu wizard 4 hình thức KM, bộ lọc Phát hành mã/Hiệu lực & cột Ngân sách đã dùng]`)**:
   - Bổ sung modal wizard **`Chọn hình thức khuyến mại`** với 4 lựa chọn (`Giảm giá đơn hàng`, `Giảm giá hoặc tặng món theo giá trị đơn`, `Mua món được giảm giá hoặc tặng món`, `Đồng giá hoặc đồng giảm giá`).
   - Bổ sung Sidebar lọc **`Phát hành mã`** (`Tất cả`/`Không mã`/`Có mã`), **`Hiệu lực`** (`Tất cả`/`Chưa diễn ra`/`Đang diễn ra`/`Đã kết thúc`), nút `Cài đặt cột`, và cột **`Ngân sách đã dùng`**.
4. **`src/app/admin/marketing/page.tsx` & Kênh Bán Online (`[Đã có /admin/marketing — thiếu 6 kịch bản mẫu ZNS, Zalo Mini App, Website onboarding, Facebook POS & lỗi wiring tại marketing/page.tsx:156]`)**:
   - **Sửa lỗi wiring tại `src/app/admin/marketing/page.tsx:156`**: truyền `withBranchParam` trong `handleDispatch` để không mất ngữ cảnh chi nhánh khi gửi chiến dịch.
   - **Chăm sóc khách hàng qua Zalo (`#/Interaction`)**: thêm khu vực kết nối Zalo OA / ZNS và **6 kịch bản mẫu 1-click** (`Chúc mừng sinh nhật`, `Gửi thông tin khuyến mại`, `Xác nhận thông tin hóa đơn`, `Gửi thông tin đặt bàn`, `Khảo sát chất lượng dịch vụ`, `Thông báo thăng hạng thành viên`).
   - **Bán hàng Zalo Mini App (`#/ZaloZMA`)** `[Chưa có route/tab cấu hình]`: thêm tab/màn hình kích hoạt Zalo Mini App thu thập thông tin khách & đặt món qua Zalo.
   - **Website bán hàng (`#/Website` ↔ `/store`) & Bán hàng Facebook (`fbpos` — `[Chưa có trang kết nối]`)**: thêm màn hình quản trị cấu hình giao diện/tên miền cho `/store` (`Khởi tạo ngay`) và trang kết nối Fanpage / Facebook Marketing API.
5. **Bộ Nhân sự Pro Suite (`/admin/staff/*`) (`[Đã có 6 route — thiếu các cột, bộ lọc, chế độ xem & 5 trạng thái chấm công từ KiotViet]`)**:
   - **`/admin/staff` (`#/Employee`)**: bổ sung cột **`Số CMND/CCCD`**, **`Nợ và tạm ứng`**, lọc **`Phòng ban`** (`Tạo mới`) & **`Chức danh`** (`Tạo mới`), nút **`Duyệt yêu cầu`** (đơn xin nghỉ/đổi ca/bổ sung công), `Ẩn hiện cột`, `Nhập file`, và widget tiến độ **`Khởi tạo (0/5 bước)`**.
   - **`/admin/staff/attendance` (`#/TimeSheet`)**: bổ sung nút **`Duyệt chấm công`**, **`Chi tiết chấm công`**, **`Tổng số phạt vi phạm / thưởng ngày`**, chế độ **`Xem theo ca`**, 5 trạng thái legend (**`Đúng giờ`**, **`Đi muộn / Về sớm`**, **`Chấm công thiếu`**, **`Chưa chấm công`**, **`Nghỉ làm`**), và 2 nút xuất Excel chi tiết / tổng phạt-thưởng.
   - **`/admin/staff/schedule` (`#/TimeSheet/update`)**: bổ sung chế độ **`Xem theo nhân viên`** và cột **`Lương dự kiến`** cộng dồn theo tuần.
   - **`/admin/staff/commissions` (`#/Commission`)**: bổ sung bộ lọc `Kiểu hiển thị` (**`Hàng hóa`** / **`Nhân viên áp dụng`**), lọc theo bảng hoa hồng & nhóm hàng, cột **`Lợi nhuận tạm tính`**, nút `Ẩn hiện cột`.
   - **`/admin/staff/payroll` (`#/Paysheet`)**: bổ sung lọc **`Kỳ hạn trả lương`**, cột `Kỳ làm việc`, `Đã trả nhân viên`, `Còn cần trả`, và 4 trạng thái chuẩn (**`Đang tạo`**, **`Tạm tính`**, **`Đã chốt lương`**, **`Đã hủy`**).
6. **`/admin/settings` — Cổng Thanh toán QR Đa Ngân hàng (`#/payment`) (`[Chưa có trang kết nối đa ngân hàng]`)**:
   - Bổ sung giao diện đăng ký thông báo thanh toán QR cho 8 ngân hàng (`Techcombank`, `VIB`, `BIDV`, `VietinBank`, `Vietcombank`, `MB Bank`, `VPBank`, `Sacombank`), `VietQR Pay`, `VietQR Global`, `MoMo`, `Zalopay` kèm trạng thái kết nối và video/hướng dẫn từng bước.

---

## 4. Kế hoạch Kiểm thử & Xác minh

### Kiểm thử Tự động (Không làm thay đổi logic API/DB trong giai đoạn lập kế hoạch)
- `npm run typecheck` — đảm bảo 0 lỗi TypeScript.
- `npm run lint` — đảm bảo 0 lỗi ESLint/React Hooks.
- `npm run build` — build production thành công.
- `npm run test:run` — toàn bộ 39 bộ unit + PostgreSQL integration tests pass (`259/259`).
- `BASE_URL=http://localhost:3000 npm run test:kiot-parity` — toàn bộ route & API parity pass (cập nhật danh sách route mới khi triển khai code).
- **Kiểm tra sạch repo trong giai đoạn lập kế hoạch**: `git status --short` và `git diff --stat` xác nhận **chỉ có `plan.md` thay đổi**, không chạm mã nguồn ứng dụng, schema DB hay file cấu hình nào khác.

### Kiểm thử Trực quan UI/UX & Chức năng Mở rộng trên Trình duyệt
Chạy kiểm tra bằng Browser Subagent trên các kích thước màn hình thực tế:
1. **Desktop (`1440×900` & `1280×800`)**:
   - Các màn hiện có: `/admin`, `/admin/menu`, `/admin/invoices`, `/admin/tables`, `/admin/reports`, `/pos`, `/kds`. Xác nhận phần nội dung chính (bảng/menu) chiếm đa số màn hình ngay lượt nhìn đầu, thanh điều hướng & nút thao tác không chồng chữ/rớt hàng.
   - **Màn hình Lễ tân (`/reception`)**: kiểm tra truy cập bằng tài khoản Lễ tân/Thu ngân không bị chặn bởi `admin/layout.tsx`, hoạt động đủ Tab `Theo lịch` (`Ngày`/`Tuần`/`Tháng`, `00:00–23:00`, `Chờ xếp bàn`), Tab `Theo danh sách` (8 cột), và Modal `Thêm mới đặt bàn` (`Tìm KH F4`, `Tạo KH mới`, `Xem bàn trống`, `Lưu & In`).
   - **Các phân hệ Gap mới & Sửa lỗi wiring**: `/admin/manufacturing`, `/admin/purchase-invoices`, `/admin/orders`, `/admin/damage-items`, `/admin/e-menu`, `/admin/staff/settings`, `/admin/tax-declaration`, `/admin/payment`, `/admin/settings` (6 nhóm `#/PosParameter` + `#/PrintTemplates`); xác nhận `/admin/internal-use` load đủ danh sách nguyên liệu (`invData.items`), `/admin/e-invoices` hỗ trợ chọn nhiều `orderIds[]` & xem trước XML NĐ 123, `/display` hiển thị khuyến mại động từ `/api/admin/promotions` & ảnh slide cấu hình, và `/admin/marketing` gửi `withBranchParam`.
2. **Tablet cảm ứng (`1024×768`)**: `/pos`, `/reception` và `/kds`. Xác nhận `PosTopBar` gọn sạch, nút `Thanh toán (F9)` luôn ghim cố định không bị đẩy khuất, các modal thu ngân mới (`Lập phiếu thu`, `Chọn HĐ trả hàng`, `Thiết lập giá`, `Cài đặt chung`) và modal KDS (`Cài đặt`, `Báo hết/Báo còn`) thao tác chạm mượt.
3. **Mobile (`390×844`)**: `/waiter` và `/store/main-branch`. Xác nhận thao tác 1 tay mượt, card món không bị khoảng trắng thừa, giỏ hàng dễ mở.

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
