/** 內嵌於 <script> 的 JSON：跳脫可提前結束標籤或造成語法問題的字元 */
const scriptJson = (value: unknown) =>
  JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

const text = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : "");

/** payload 未經簽章，視為不可信輸入：只取需要的欄位、限制長度，並安全序列化 */
export function storeSelectedPage(payload: Record<string, unknown>, targetOrigin: string, nonce: string): string {
  const message = {
    type: "ECPAY_CVS_SELECT",
    cvsStoreId: text(payload.CVSStoreID, 20).replace(/[^A-Za-z0-9]/g, ""),
    cvsStoreName: text(payload.CVSStoreName, 100),
    cvsStoreAddress: text(payload.CVSAddress, 200),
    cvsSubType: text(payload.LogisticsSubType, 20).replace(/[^A-Za-z0-9]/g, ""),
  };
  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8">
  <title>門市選擇成功</title>
  <style nonce="${nonce}">
          body {
            font-family: sans-serif;
            display: flex;
            align-items: center;
            justify-content: center;
            height: 100vh;
            margin: 0;
            background-color: #f9fafb;
            color: #111827;
          }
          .card {
            background: white;
            padding: 30px;
            border-radius: 12px;
            box-shadow: 0 4px 6px -1px rgb(0 0 0 / 0.1);
            text-align: center;
          }
          .spinner {
            border: 3px solid #f3f3f3;
            border-top: 3px solid #ea580c;
            border-radius: 50%;
            width: 24px;
            height: 24px;
            animation: spin 1s linear infinite;
            margin: 0 auto 15px;
          }
          @keyframes spin {
            0% { transform: rotate(0deg); }
            100% { transform: rotate(360deg); }
          }
        </style>
</head>
<body>
  <div class="card">
    <div class="spinner"></div>
    <h3>門市選擇成功</h3>
    <p>正在自動帶入資料並返回結帳頁面...</p>
  </div>
  <script nonce="${nonce}">
    if (window.opener) window.opener.postMessage(${scriptJson(message)}, ${scriptJson(targetOrigin)});
    setTimeout(() => window.close(), 500);
  </script>
</body>
</html>`;
}
