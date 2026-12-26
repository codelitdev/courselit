export type RazorpayCheckoutData = {
  publicKey: string;
  orderId?: string;
  subscriptionId?: string;
  customerEmail?: string;
  customerName?: string;
  /** Attached to the learner's payment (a trial's authorisation, for one). */
  notes?: Record<string, string>;
};

declare global {
  interface Window {
    Razorpay?: new (options: {
      key: string;
      order_id?: string;
      subscription_id?: string;
      name: string;
      description: string;
      prefill?: { name?: string; email?: string };
      notes?: Record<string, string>;
      handler?: (response: unknown) => void;
      modal?: { ondismiss?: () => void };
    }) => { open(): void };
  }
}

/** Razorpay errors in one language (`checkout.razorpay.*` in client components). */
export type RazorpayText = {
  loadFailed: string;
  misconfigured: string;
  unavailable: string;
};

export const ENGLISH_RAZORPAY_TEXT: RazorpayText = {
  loadFailed: "Unable to load Razorpay.",
  misconfigured: "Razorpay checkout is not configured correctly.",
  unavailable: "Razorpay is unavailable.",
};

async function loadRazorpayScript(text: RazorpayText) {
  if (window.Razorpay) return;
  await new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>("script[data-razorpay]");
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener("error", () => reject(new Error(text.loadFailed)), { once: true });
      return;
    }
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.dataset.razorpay = "true";
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(text.loadFailed));
    document.head.appendChild(script);
  });
}

export async function openRazorpayCheckout(input: {
  data: RazorpayCheckoutData;
  name: string;
  description: string;
  text?: RazorpayText;
}): Promise<"submitted" | "dismissed"> {
  const { data } = input;
  const text = input.text ?? ENGLISH_RAZORPAY_TEXT;
  if (!data.publicKey || (!data.orderId && !data.subscriptionId)) {
    throw new Error(text.misconfigured);
  }
  await loadRazorpayScript(text);
  const Razorpay = window.Razorpay;
  if (!Razorpay) throw new Error(text.unavailable);
  return new Promise((resolve) => {
    const checkout = new Razorpay({
      key: data.publicKey,
      order_id: data.orderId,
      subscription_id: data.subscriptionId,
      name: input.name,
      description: input.description,
      prefill: { name: data.customerName, email: data.customerEmail },
      ...(data.notes ? { notes: data.notes } : {}),
      handler: () => resolve("submitted"),
      modal: { ondismiss: () => resolve("dismissed") },
    });
    checkout.open();
  });
}
