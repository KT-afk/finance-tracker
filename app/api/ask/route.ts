import { NextRequest, NextResponse } from "next/server"
import { describeAgentError } from "@/lib/agent/agent-error"
import { runFinanceAgent } from "@/lib/agent/run-finance-agent"
import { loadHistory, saveExchange } from "@/lib/agent/conversation"

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null)
  const question =
    typeof body?.question === "string" ? body.question.trim() : ""
  if (!question)
    return NextResponse.json({ error: "question is required" }, { status: 400 })
  try {
    const history = await loadHistory("web", "ask", new Date())
    const answer = await runFinanceAgent(question, { history, source: "web" })
    await saveExchange({
      question,
      answer: answer.text,
      source: "web",
      topic: "ask",
      at: new Date(),
    })
    return NextResponse.json({
      text: answer.text,
      answer_data: null,
      proposals: answer.proposals,
    })
  } catch (error) {
    console.error("Ask question failed", error)
    // Says why (key, credit, busy service) without passing on details
    return NextResponse.json(
      { error: describeAgentError(error) },
      { status: 500 }
    )
  }
}
