# Sổ Thu Chi

Web quản lý thu chi cá nhân: PWA trên GitHub Pages, dữ liệu trong Google Sheet, máy chủ là Google Apps Script, Claude đọc câu gõ nhanh và ảnh hóa đơn.

- Web: https://kienltvnwork.github.io/thu-chi/
- Google Sheet (dữ liệu): https://docs.google.com/spreadsheets/d/1DNNE4m10JNv952q7C08KLhN9Vv2LrZr2N6aYKI19wr0/edit
- Apps Script (máy chủ): https://script.google.com/d/1_xawagtjzcoROLqrURi-zNqev6i-d_rsxo32xZ7im5X_ltC3HKDRb3Lt/edit

## Cài đặt lần đầu (làm một lần)

1. Mở Apps Script ở link trên, chọn hàm **setup** trên thanh công cụ, bấm **Chạy**.
2. Google hỏi quyền: chọn tài khoản → **Nâng cao** → **Đi tới Sổ Thu Chi (không an toàn)** → **Cho phép**.
   Cảnh báo này xuất hiện vì script do chính bạn tạo, chưa qua kiểm duyệt của Google.
3. Mở web, đặt **mã PIN** (4–6 số) và dán **Claude API key**.
4. Vào **Thêm → Ví & tài khoản**, chạm từng ví để nhập số dư hiện tại, đổi tên cho đúng ngân hàng của bạn.
5. Trên iPhone: mở web bằng Safari → nút Chia sẻ → **Thêm vào Màn hình chính**.

## Cấu trúc

| File | Vai trò |
|---|---|
| `index.html`, `styles.css`, `app.js` | Giao diện |
| `store.js` | Lưu trên máy, hàng chờ offline, đồng bộ với Apps Script |
| `config.js` | Địa chỉ Apps Script Web App |
| `sw.js`, `manifest.webmanifest`, `icons/` | PWA (cài lên màn hình chính, mở khi mất mạng) |
| `backend/Code.js` | API, PIN, Claude, khoản định kỳ, email |

## Bảo mật

- PIN được băm và kiểm tra ở Apps Script; sai 5 lần thì khóa 15 phút.
- Claude API key nằm trong Script Properties của Apps Script, không có trong code web.
- Repo công khai chỉ chứa code. Dữ liệu tiền nằm trong Google Sheet riêng của bạn.

## Cập nhật máy chủ

```bash
clasp push -f
clasp update-deployment AKfycbxoBeEdPHfLuG8cDMPOx1YsIwCHN_aiJIhq1E93N_vsFX71amSdtLdXX-KA24Kbkb02-g
```

Đổi model Claude: Apps Script → Cài đặt dự án → Script Properties → `CLAUDE_MODEL` (mặc định `claude-haiku-5-5`).
