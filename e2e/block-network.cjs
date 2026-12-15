// 測試時 API 不得連線到任何外部服務（例如綠界沙箱）
const original = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const { hostname } = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (!["localhost", "127.0.0.1"].includes(hostname)) throw new Error(`e2e 已阻擋外部連線：${hostname}`);
  return original(input, init);
};
