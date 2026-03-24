import { NextResponse } from "next/server";
import type { Browser } from "puppeteer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ExportItem = {
  id: string;
  html: string;
};

type Body = {
  html?: string;
  items?: ExportItem[];
  width?: number;
  height?: number;
  deviceScaleFactor?: number;
  transparent?: boolean;
};

let browserPromise: Promise<Browser> | null = null;

function wrapHtml(inner: string) {
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <script src="https://cdn.tailwindcss.com"></script>

    <style>
      html, body { margin: 0; padding: 0; background: transparent; }

      /* ✅ Tus tamaños custom */
      .h-130 { height: 32.5rem; }
      .w-90  { width: 22.5rem; }

      body { display: grid; place-items: center; min-height: 100vh; }
    </style>
  </head>
  <body>${inner}</body>
</html>`;
}

async function launchBrowser(): Promise<Browser> {
  // En Vercel: puppeteer-core + chromium-min
  if (process.env.VERCEL) {
    const puppeteer = (await import("puppeteer-core")).default;
    const chromium = (await import("@sparticuz/chromium")).default;

    const brotliPath = `${process.cwd()}/chromium-brotli`;
    const executablePath = await chromium.executablePath(brotliPath);

    return puppeteer.launch({
      args: [...chromium.args, "--no-sandbox", "--disable-setuid-sandbox"],
      executablePath,
      headless: true,
    }) as Promise<Browser>;
  }

  // En local: puppeteer completo (más simple)
  const puppeteer = (await import("puppeteer")).default;
  return puppeteer.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });
}

async function getBrowser() {
  if (!browserPromise) {
    browserPromise = launchBrowser().catch((error) => {
      browserPromise = null;
      throw error;
    });
  }

  return await browserPromise;
}

async function renderPngBase64(
  html: string,
  options: {
    width: number;
    height: number;
    deviceScaleFactor: number;
    transparent: boolean;
  }
) {
  const browser = await getBrowser();
  const page = await browser.newPage();

  try {
    await page.setViewport({
      width: options.width,
      height: options.height,
      deviceScaleFactor: options.deviceScaleFactor,
    });

    await page.setContent(wrapHtml(html), {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    });

    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 200)));

    await page.evaluate(async () => {
      // @ts-ignore
      if (document.fonts?.ready) {
        // @ts-ignore
        await document.fonts.ready;
      }
    });

    await page.waitForFunction(
      () => {
        const imgs = Array.from(
          document.querySelectorAll<HTMLImageElement>("#card-export img")
        );
        if (imgs.length === 0) return true;
        return imgs.every((img) => img.complete && img.naturalWidth > 0);
      },
      { timeout: 30_000 }
    );

    const el = await page.$("#card-export");
    if (!el) {
      throw new Error("No se encontró #card-export en el HTML enviado");
    }

    const png = await el.screenshot({
      type: "png",
      omitBackground: options.transparent,
      encoding: "base64",
    });

    return png;
  } finally {
    await page.close();
  }
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as Body;

    const items = Array.isArray(body.items)
      ? body.items
      : body.html
        ? [{ id: "single", html: body.html }]
        : [];

    if (items.length === 0 || items.some((item) => !item.html || typeof item.html !== "string")) {
      return NextResponse.json(
        { error: "Falta 'items' con HTML válido o 'html' (string)" },
        { status: 400 }
      );
    }

    const width = Number(body.width ?? 1000);
    const height = Number(body.height ?? 1600);
    const deviceScaleFactor = Number(body.deviceScaleFactor ?? 2);
    const transparent = Boolean(body.transparent ?? false);

    const renderedItems = [] as Array<{ id: string; pngBase64: string }>;

    for (const item of items) {
      const pngBase64 = await renderPngBase64(item.html, {
        width,
        height,
        deviceScaleFactor,
        transparent,
      });

      renderedItems.push({ id: item.id, pngBase64 });
    }

    if (body.html && !body.items) {
      const first = renderedItems[0];
      return new NextResponse(Buffer.from(first.pngBase64, "base64"), {
        status: 200,
        headers: {
          "Content-Type": "image/png",
          "Cache-Control": "no-store",
        },
      });
    }

    return NextResponse.json({ items: renderedItems }, { status: 200 });
  } catch (e: any) {
    return NextResponse.json(
      {
        error: "Error en /api/png",
        message: e?.message ?? String(e),
        stack: e?.stack ?? null,
        vercel: Boolean(process.env.VERCEL),
      },
      { status: 500 }
    );
  }
}
