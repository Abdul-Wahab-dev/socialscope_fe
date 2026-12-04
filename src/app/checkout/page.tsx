// "use client";

// import Script from "next/script";
// import { useEffect, useState } from "react";
// import { useRouter } from "next/navigation";

// declare global {
//   interface Window {
//     Paddle?: {
//       Environment: {
//         set: (environment: "sandbox" | "production") => void;
//       };
//       Initialize: (options: {
//         token: string;
//         checkout?: {
//           settings?: {
//             displayMode?: "overlay" | "inline";
//             theme?: "light" | "dark";
//             locale?: string;
//           };
//         };
//       }) => void;
//     };
//   }
// }

// const PADDLE_CLIENT_TOKEN = process.env.NEXT_PUBLIC_PADDLE_CLIENT_TOKEN;
// const PADDLE_ENV = process.env.NEXT_PUBLIC_PADDLE_ENV;

// export default function CheckoutPage() {
//   const [error, setError] = useState<string | null>(null);
//   const [paymentId, setPaymentId] = useState<string | null>(null);
//   const router = useRouter();

//   useEffect(() => {
//     const transactionId = new URLSearchParams(window.location.search).get(
//       "_ptxn"
//     );

//     const paymentIdFromUrl = new URLSearchParams(window.location.search).get(
//       "paymentId"
//     );
//     if (paymentIdFromUrl) {
//       setPaymentId(paymentIdFromUrl);
//     }
//     if (!transactionId) {
//       setError("Checkout link is missing its transaction ID.");
//       return;
//     }

//     if (!PADDLE_CLIENT_TOKEN) {
//       setError("Paddle is not configured. Please try again later.");
//       return;
//     }

//     if (PADDLE_ENV !== "sandbox" && PADDLE_ENV !== "production") {
//       setError("Paddle environment is not configured correctly.");
//     }
//   }, []);

//   const initializePaddle = () => {
//     if (!window.Paddle || !PADDLE_CLIENT_TOKEN) {
//       setError("Unable to load Paddle checkout. Please refresh and try again.");
//       return;
//     }

//     // Set sandbox before initialization when testing.
//     if (PADDLE_ENV === "sandbox") {
//       window.Paddle.Environment.set("sandbox");
//     }

//     window.Paddle.Initialize({
//       token: PADDLE_CLIENT_TOKEN,
//       checkout: {
//         settings: {
//           displayMode: "overlay",
//           theme: "light",
//           locale: "en",
//         },
//       },
//     });
//   };

//   return (
//     <main className="mx-auto flex min-h-screen max-w-xl items-center justify-center px-6">
//       <section className="w-full text-center">
//         <h1 className="text-2xl font-semibold">Secure checkout</h1>
//         <p className="mt-2 text-gray-600">Loading your payment details…</p>

//         {error && (
//           <p role="alert" className="mt-4 text-sm text-red-600">
//             {error}
//           </p>
//         )}
//       </section>

//       <Script
//         src="https://cdn.paddle.com/paddle/v2/paddle.js"
//         strategy="afterInteractive"
//         onReady={initializePaddle}
//         onError={() =>
//           setError("Unable to load Paddle checkout. Please try again.")
//         }
//       />
//     </main>
//   );
// }

"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { initializePaddle } from "@paddle/paddle-js";

export default function CheckoutPage() {
  const [paymentId, setPaymentId] = useState<string | null>(null);
  const router = useRouter();

  useEffect(() => {
    let cancelled = false;
    const paymentIdFromUrl = new URLSearchParams(window.location.search).get(
      "paymentId"
    );

    const setupPaddle = async () => {
      const paddle = await initializePaddle({
        environment: "sandbox",
        token: process.env.NEXT_PUBLIC_PADDLE_CLIENT_TOKEN!,
        checkout: {
          settings: {
            displayMode: "overlay",
          },
        },
        eventCallback: (event) => {
          if (event.name === "checkout.completed") {
            const txnId = event.data?.transaction_id;

            if (txnId) {
              router.replace(`/checkout/success?paymentId=${paymentIdFromUrl}`);
              router.refresh();
            }
          }

          // Optional: only send the user away if closing the checkout
          // should return them to pricing in your product flow.
          if (event.name === "checkout.closed") {
            router.back();
          }
        },
      });

      if (cancelled) return;

      // Paddle's payment-link URL uses _ptxn to identify the transaction.
      // Paddle.js opens that checkout when initialized on this page.
      if (!paddle) {
        console.error("Paddle failed to initialize");
      }
    };

    void setupPaddle();

    return () => {
      cancelled = true;
    };
  }, [router]);

  return <main>Loading secure checkout…</main>;
}
