# VS Translate

Bôi đen văn bản trong VS Code để dịch ngay tại chỗ trong một popup, kèm phiên âm và từ điển theo từ loại.

## Cách dùng

| Thao tác | Kết quả |
|---|---|
| Bôi đen rồi nhấn **Shift 2 lần** liên tiếp | Dịch vùng đang bôi đen, hiện popup ngay tại chỗ |
| **Double-click** vào một từ | Dịch ngay, hiện popup kèm phiên âm + từ điển theo từ loại |
| Chuột phải → **Dịch đoạn bôi đen** | Như phím tắt |
| Trong **preview** (Markdown preview, preview của extension khác...): bôi đen rồi nhấn **Shift 2 lần**, hoặc chuột phải → **Dịch đoạn bôi đen** | Kết quả hiện ở khung **VS Translate → Bản dịch** trong panel phía dưới |
| Status bar **Dịch: VI** | Mở menu nhanh: đổi ngôn ngữ, nguồn dịch, bật/tắt chế độ |

Trong popup kết quả có nút **Copy** (copy bản dịch) và **Thay thế** (thay vùng bôi đen bằng bản dịch, hoặc bằng một nghĩa cụ thể trong từ điển).

> **Vì sao trong preview kết quả không hiện popup tại chỗ?** VS Code không cho extension chèn giao diện vào preview của extension khác. Khi dịch trong preview, extension tạm dùng lệnh Copy của VS Code để lấy đoạn bôi đen, rồi khôi phục lại clipboard của bạn ngay sau đó.

## Đổi phím tắt

Mở menu ở status bar → **Đổi phím tắt dịch** (hoặc Command Palette → `VS Translate: Đổi phím tắt dịch`).
Màn hình Keyboard Shortcuts sẽ mở sẵn lệnh dịch: nhấp đúp vào dòng đó, nhấn tổ hợp phím mới rồi Enter.

## Nguồn dịch

- **Google Translate** (mặc định, miễn phí, không cần key): có từ điển theo từ loại và phiên âm IPA cho từ tiếng Anh.
- **OpenAI**, **Gemini**, **DeepL**: cần API Key (nhập khi chọn nguồn dịch, hoặc trong Settings `vsTranslate.*`).

## Cài đặt từ GitHub

Yêu cầu VS Code 1.85 trở lên. Không cần cài Node.js hay thư viện nào khác.

### Cách 1: Tải file từ trang Releases (khuyên dùng)

1. Vào trang **[Releases](https://github.com/pytago02/vs-translate/releases/latest)** và tải file **`vs-translate.vsix`**.
2. Mở VS Code → tab Extensions (`Ctrl+Shift+X`) → nút `...` ở góc trên → **Install from VSIX...** → chọn file vừa tải.
3. Nếu VS Code yêu cầu thì bấm **Reload**. Xong!

### Cách 2: Cài bằng dòng lệnh

**Windows (PowerShell):**

```powershell
curl.exe -L -o vs-translate.vsix https://github.com/pytago02/vs-translate/releases/latest/download/vs-translate.vsix
code --install-extension vs-translate.vsix
```

**macOS / Linux:**

```bash
curl -L -o vs-translate.vsix https://github.com/pytago02/vs-translate/releases/latest/download/vs-translate.vsix
code --install-extension vs-translate.vsix
```

> Nếu báo không tìm thấy lệnh `code`: trong VS Code nhấn `Ctrl+Shift+P` → **Shell Command: Install 'code' command in PATH** (macOS), hoặc dùng Cách 1.

### Cách 3: Build từ mã nguồn (cần Node.js 18+)

```bash
git clone https://github.com/pytago02/vs-translate.git
cd vs-translate
npm install
npm run package                      # tạo file vs-ddict-translate-<version>.vsix
code --install-extension vs-ddict-translate-<version>.vsix   # vd: vs-ddict-translate-1.0.1.vsix
```

### Cập nhật / gỡ cài đặt

- **Cập nhật:** tải bản `.vsix` mới từ Releases rồi cài đè như trên (dòng lệnh thêm `--force`).
- **Gỡ:** tab Extensions → tìm **VS Translate** → **Uninstall**.

## Phát hành bản mới (cho người bảo trì)

Tăng `version` trong `package.json`, commit, rồi đẩy tag:

```bash
git tag v1.0.1
git push origin v1.0.1
```

GitHub Actions sẽ tự build file `.vsix` và tạo Release đính kèm file.

Hoặc mở thư mục này trong VS Code và nhấn **F5** để chạy thử trong cửa sổ Extension Development Host.

## Cấu hình

| Setting | Mặc định | Ý nghĩa |
|---|---|---|
| `vsTranslate.targetLanguage` | `vi` | Ngôn ngữ đích |
| `vsTranslate.sourceLanguage` | `auto` | Ngôn ngữ nguồn |
| `vsTranslate.enableDoubleClick` | `true` | Dịch ngay khi double-click |
| `vsTranslate.provider` | `google` | `google` / `openai` / `gemini` / `deepl` |
