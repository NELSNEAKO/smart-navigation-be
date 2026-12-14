// Groq: free hosted open-weight AI models with an OpenAI-compatible API.
// Get a free key at console.groq.com and set GROQ_API_KEY (Render: Environment; never commit it).
// GROQ_MODEL lets you switch models without a code change (Groq retires models over time,
// see console.groq.com/docs/models).

const URL = 'https://api.groq.com/openai/v1/chat/completions'
export const GROQ_MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-120b'

export const groqReady = () => Boolean(process.env.GROQ_API_KEY)

export class GroqError extends Error {
  constructor(status, message, body = '') {
    super(message)
    this.status = status
    this.body = body
  }
}

/** One chat completion. Returns the assistant message ({ content, tool_calls }). */
export async function groqChat({ messages, tools, temperature = 0.3, maxTokens = 700 }) {
  if (!groqReady()) throw new GroqError(503, 'GROQ_API_KEY is not set')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 25_000)
  let res
  try {
    res = await fetch(URL, {
      method: 'POST',
      signal: controller.signal,
      headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: GROQ_MODEL,
        messages,
        tools,
        tool_choice: tools ? 'auto' : undefined,
        temperature,
        max_tokens: maxTokens,
        // gpt-oss models think before answering; keep it short so replies feel fast.
        ...(GROQ_MODEL.startsWith('openai/gpt-oss') && { reasoning_effort: 'low' }),
      }),
    })
  } catch (err) {
    throw new GroqError(502, err.name === 'AbortError' ? 'Groq took too long to answer' : `Could not reach Groq: ${err.message}`)
  } finally {
    clearTimeout(timer)
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new GroqError(res.status, `Groq returned ${res.status}`, body.slice(0, 500))
  }
  const data = await res.json()
  return data.choices?.[0]?.message ?? {}
}
