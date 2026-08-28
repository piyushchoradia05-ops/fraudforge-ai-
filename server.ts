import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI } from "@google/genai";
import {
  INITIAL_KPIS,
  INITIAL_MODEL_MONITOR,
  INITIAL_DRIFT_DATA,
  INITIAL_NETWORK_GRAPH,
  INITIAL_ALERTS,
  INITIAL_SETTINGS,
  generateInitialTransactions,
  generateSampleTransaction
} from "./src/lib/mockData";
import { TransactionRecord, KPIData, FraudAlertItem, SystemSettingsConfig } from "./src/types";

const PORT = 3000;

// In-memory Server State
let serverTransactions: TransactionRecord[] = generateInitialTransactions(50);
let serverAlerts: FraudAlertItem[] = [...INITIAL_ALERTS];
let serverSettings: SystemSettingsConfig = { ...INITIAL_SETTINGS };
let serverKpis: KPIData = { ...INITIAL_KPIS };
let analystFeedbackCount = 142;
let confirmedFraudCount = 118;
let falsePositiveCount = 24;

// Lazy-initialized Gemini Client
let geminiClient: GoogleGenAI | null = null;
function getGeminiClient(): GoogleGenAI | null {
  if (!geminiClient && process.env.GEMINI_API_KEY) {
    try {
      geminiClient = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    } catch (e) {
      console.warn("Gemini client initialization warning:", e);
    }
  }
  return geminiClient;
}

async function startServer() {
  const app = express();
  app.use(express.json());

  // ----------------------------------------------------
  // Core REST API Endpoints
  // ----------------------------------------------------

  // Health & Subsystem Status
  app.get("/api/health", (_req, res) => {
    res.json({
      status: "healthy",
      service: "FraudForge AI Engine",
      version: "2.4.0",
      timestamp: Math.floor(Date.now() / 1000),
      subsystems: {
        ml_ensemble: "operational",
        behavioral_profiler: "operational",
        velocity_detector: "operational",
        graph_network: "operational",
        shap_explainer: "operational"
      }
    });
  });

  app.get("/api/system/status", (_req, res) => {
    res.json({
      status: "online",
      environment: process.env.NODE_ENV || "development",
      models_loaded: {
        xgboost: true,
        isolation_forest: true,
        autoencoder: true
      },
      target_latency: "<50ms",
      timestamp: Math.floor(Date.now() / 1000)
    });
  });

  // 1. Transactions - Recent Stream
  app.get("/api/fraud/recent", (req, res) => {
    const limit = parseInt(req.query.limit as string) || 50;
    const riskLevel = req.query.risk_level as string;

    let filtered = [...serverTransactions];
    if (riskLevel && riskLevel !== "ALL") {
      filtered = filtered.filter(t => t.risk_level === riskLevel);
    }
    res.json(filtered.slice(0, limit));
  });

  // 2. Transactions - Score Single Transaction
  app.post("/api/fraud/score", (req, res) => {
    const payload = req.body || {};
    const amt = parseFloat(payload.amount) || 120.0;
    const isAttack = payload.scenario_tag?.includes("attack") || payload.scenario_tag?.includes("ato") || amt > 2500;
    const isMed = amt > 600;

    const riskScore = isAttack ? Math.min(99.2, 85 + Math.random() * 14) : isMed ? 58.0 + Math.random() * 15 : 8.0 + Math.random() * 18;
    const riskLevel = riskScore >= 80 ? "CRITICAL" : riskScore >= 65 ? "HIGH" : riskScore >= 35 ? "MEDIUM" : "LOW";
    const decision = riskScore >= 80 ? "DECLINE" : riskScore >= 65 ? "CHALLENGE_2FA" : riskScore >= 35 ? "REVIEW" : "APPROVE";

    const scored = generateSampleTransaction({
      amount: amt,
      merchant_name: payload.merchant_name || "Online Merchant",
      merchant_category: payload.merchant_category || "retail",
      city: payload.city || "New York",
      country: payload.country || "USA",
      device_id: payload.device_id || "DEV_SIMULATED_01",
      ip_address: payload.ip_address || "198.51.100.22",
      risk_score: parseFloat(riskScore.toFixed(1)),
      risk_level: riskLevel,
      decision: decision,
      user_id: payload.user_id || "USR_SIMULATOR",
      why_flagged_summary: isAttack
        ? `Simulated Attack Vector Triggered: High dollar velocity ($${amt.toFixed(2)}) with ensemble anomaly score.`
        : `Transaction passed baseline statistical bounds.`
    });

    serverTransactions.unshift(scored);
    if (serverTransactions.length > 200) serverTransactions.pop();

    res.json(scored);
  });

  // 3. Transactions - Ingest Next Simulated Event
  app.post("/api/fraud/stream/next", (_req, res) => {
    const newTx = generateSampleTransaction();
    serverTransactions.unshift(newTx);
    if (serverTransactions.length > 200) serverTransactions.pop();

    // Trigger alert if high risk
    if (newTx.risk_level === "CRITICAL" || newTx.risk_level === "HIGH") {
      const newAlert: FraudAlertItem = {
        id: `ALT-${Math.floor(1000 + Math.random() * 9000)}`,
        transaction_id: newTx.transaction_id,
        timestamp: newTx.timestamp,
        title: `${newTx.risk_level} Risk Surge: ${newTx.merchant_name} ($${newTx.amount.toFixed(2)})`,
        severity: newTx.risk_level,
        threat_category: newTx.amount > 2000 ? "ANOMALOUS_AMOUNT" : "CARD_TESTING",
        status: "OPEN",
        assigned_to: "Analyst Queue",
        amount: newTx.amount,
        user_id: newTx.user_id,
        device_id: newTx.device_id,
        merchant_name: newTx.merchant_name,
        risk_score: newTx.risk_score,
        sla_deadline_sec: newTx.risk_level === "CRITICAL" ? 180 : 420,
        tags: ["Real-time Stream", newTx.city, newTx.merchant_category],
        summary: newTx.why_flagged_summary
      };
      serverAlerts.unshift(newAlert);
      if (serverAlerts.length > 100) serverAlerts.pop();
    }

    res.json(newTx);
  });

  // 4. System Metrics & Observability
  app.get("/api/fraud/metrics", (_req, res) => {
    res.json({
      kpis: serverKpis,
      model_performance: INITIAL_MODEL_MONITOR,
      feature_drift: INITIAL_DRIFT_DATA
    });
  });

  // 5. Test Scenarios
  app.get("/api/fraud/scenarios", (_req, res) => {
    res.json([
      {
        id: "SCN_01",
        name: "Coordinated Card Testing Attack",
        description: "Automated botnet firing 10 micro-transactions across different merchants within 1 minute.",
        expected_decision: "DECLINE",
        payload: {
          amount: 1.50,
          merchant_name: "Digital Prepaid Gift Store",
          merchant_category: "crypto_giftcard",
          city: "Bucharest",
          country: "Romania",
          device_id: "DEV_ROGUE_999",
          ip_address: "185.220.101.44",
          scenario_tag: "card_testing_attack",
          transaction_hour: 3
        }
      },
      {
        id: "SCN_02",
        name: "Account Takeover (Impossible Velocity)",
        description: "High-value luxury purchase in Singapore 15 minutes after London chip authorization.",
        expected_decision: "DECLINE",
        payload: {
          amount: 4250.00,
          merchant_name: "Marina Bay Sands Luxury",
          merchant_category: "luxury",
          city: "Singapore",
          country: "Singapore",
          device_id: "DEV_NEW_EMULATOR",
          ip_address: "103.253.25.1",
          scenario_tag: "ato_velocity_attack",
          transaction_hour: 4
        }
      },
      {
        id: "SCN_03",
        name: "High-Value Crypto Cashout",
        description: "Sudden $8,500 liquidation on crypto exchange from an account with $45 average spending.",
        expected_decision: "CHALLENGE_2FA",
        payload: {
          amount: 8500.00,
          merchant_name: "CryptoGate Global",
          merchant_category: "crypto_giftcard",
          city: "New York",
          country: "USA",
          device_id: "DEV_KNOWN_552",
          ip_address: "192.168.1.100",
          scenario_tag: "crypto_cashout_spike",
          transaction_hour: 14
        }
      },
      {
        id: "SCN_04",
        name: "Legitimate Habitual Supermarket Run",
        description: "Routine grocery shopping at known Target location during normal weekday hours.",
        expected_decision: "APPROVE",
        payload: {
          amount: 42.18,
          merchant_name: "Target Superstore",
          merchant_category: "retail",
          city: "Chicago",
          country: "USA",
          device_id: "DEV_IPHONE_15",
          ip_address: "73.189.44.12",
          scenario_tag: "normal_user_purchase",
          transaction_hour: 18
        }
      }
    ]);
  });

  // 6. Alerts & Queue Management
  app.get("/api/alerts", (_req, res) => {
    res.json(serverAlerts);
  });

  app.patch("/api/alerts/:id/status", (req, res) => {
    const alertId = req.params.id;
    const { status } = req.body;
    serverAlerts = serverAlerts.map(a => (a.id === alertId ? { ...a, status } : a));
    res.json({ success: true, alertId, status });
  });

  // 7. Graph Network
  app.get("/api/graph/network", (_req, res) => {
    res.json(INITIAL_NETWORK_GRAPH);
  });

  // 8. Drift Monitoring & Retraining
  app.get("/api/drift/report", (_req, res) => {
    res.json(INITIAL_DRIFT_DATA);
  });

  app.post("/api/models/retrain", (_req, res) => {
    res.json({
      status: "SUCCESS",
      message: "Automated ML retraining pipeline finished successfully. Validation AUC-PR improved +0.014."
    });
  });

  // 9. Feedback & Human-in-the-loop Calibration
  app.post("/api/feedback/submit", (req, res) => {
    const { transaction_id, feedback_type } = req.body;
    analystFeedbackCount += 1;
    if (feedback_type === "CONFIRM_FRAUD") {
      confirmedFraudCount += 1;
    } else {
      falsePositiveCount += 1;
    }

    serverTransactions = serverTransactions.map(t =>
      t.transaction_id === transaction_id ? { ...t, analyst_feedback: feedback_type } : t
    );

    res.json({
      success: true,
      message: `Feedback recorded as ${feedback_type}. Updated dynamic trust weights.`,
      stats: {
        total_reviewed: analystFeedbackCount,
        confirmed_fraud: confirmedFraudCount,
        false_positives: falsePositiveCount,
        precision_gain_pct: 1.84
      }
    });
  });

  app.get("/api/feedback/stats", (_req, res) => {
    res.json({
      total_reviewed: analystFeedbackCount,
      confirmed_fraud: confirmedFraudCount,
      false_positives: falsePositiveCount,
      precision_gain_pct: 1.84,
      recent_feedbacks: [
        {
          id: "FB_01",
          transaction_id: "TX_TEST_9941",
          feedback_type: "CONFIRM_FRAUD",
          analyst_notes: "Card testing sequence on prepaid gift cards verified.",
          timestamp: Date.now() / 1000 - 3600,
          analyst_id: "ANALYST_01"
        }
      ]
    });
  });

  // 10. Settings & Custom Heuristics
  app.get("/api/settings", (_req, res) => {
    res.json(serverSettings);
  });

  app.post("/api/settings", (req, res) => {
    serverSettings = { ...serverSettings, ...req.body };
    res.json(serverSettings);
  });

  // 11. AI Explainability with Gemini (Optional Server-Side)
  app.post("/api/fraud/explain", async (req, res) => {
    const { transaction } = req.body;
    const ai = getGeminiClient();
    if (!ai || !transaction) {
      return res.json({
        narrative: transaction?.ai_risk_explanation || "Elevated anomaly risk flagged across velocity and device vectors."
      });
    }

    try {
      const response = await ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: `You are a Tier-3 Senior Fraud Forensic Analyst at a global fintech. Explain in 2 crisp, high-impact bullet points why transaction ${transaction.transaction_id} ($${transaction.amount} at ${transaction.merchant_name}, category ${transaction.merchant_category}, risk score ${transaction.risk_score}/100) was scored as ${transaction.decision}. Focus on behavioral anomalies and latent SHAP factors.`
      });
      res.json({ narrative: response.text });
    } catch (err) {
      console.warn("Gemini explanation error, using fallback narrative:", err);
      res.json({
        narrative: transaction.ai_risk_explanation || "High confidence anomaly detected in multi-model feature latent space."
      });
    }
  });

  // ----------------------------------------------------
  // Vite Integration for Single-Port Serving
  // ----------------------------------------------------
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`[Server] FraudForge AI listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("[Server] Failed to start FraudForge AI Server:", err);
});
