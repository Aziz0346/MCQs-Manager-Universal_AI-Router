import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { mode, subject, topic, content, count, difficulty } = await req.json();

    const LOVABLE_API_KEY = Deno.env.get("LOVABLE_API_KEY");
    if (!LOVABLE_API_KEY) {
      throw new Error("LOVABLE_API_KEY is not configured");
    }

    const numMcqs = Math.min(Math.max(parseInt(count) || 10, 1), 50);
    const difficultyHint = difficulty || "mixed (easy, medium, hard)";

    let userPrompt: string;

    if (mode === "topic") {
      userPrompt = `Generate exactly ${numMcqs} high-quality multiple choice questions about the following:
Subject: ${subject || "General Knowledge"}
Topic: ${topic || "Various"}
Difficulty: ${difficultyHint}

For each MCQ, you MUST provide ALL of the following metadata:
- question: The question stem
- option_a, option_b, option_c, option_d: Four answer options
- correct_option: The letter of the correct answer (A, B, C, or D)
- explanation: A detailed explanation of why the correct answer is right
- subject: The academic subject this belongs to
- topic: The primary topic
- topics: An array of relevant sub-topics (at least 2)
- category: A high-level category (e.g., "Conceptual", "Application", "Factual", "Analytical")
- difficulty: "easy", "medium", or "hard"
- tags: An array of relevant keyword tags (at least 3)`;
    } else {
      userPrompt = `Based on the following content, generate exactly ${numMcqs} high-quality multiple choice questions that test understanding of the material:

--- CONTENT ---
${(content || "").slice(0, 12000)}
--- END CONTENT ---

Difficulty: ${difficultyHint}

For each MCQ, you MUST provide ALL of the following metadata:
- question: The question stem
- option_a, option_b, option_c, option_d: Four answer options
- correct_option: The letter of the correct answer (A, B, C, or D)
- explanation: A detailed explanation of why the correct answer is right
- subject: The academic subject this belongs to (inferred from content)
- topic: The primary topic (inferred from content)
- topics: An array of relevant sub-topics (at least 2)
- category: A high-level category (e.g., "Conceptual", "Application", "Factual", "Analytical")
- difficulty: "easy", "medium", or "hard"
- tags: An array of relevant keyword tags (at least 3)`;
    }

    const systemPrompt = `You are an expert educational content creator specializing in MCQ generation with rich metadata. You always return valid JSON and never include markdown formatting or code blocks. Your MCQs are academically rigorous with plausible distractors and detailed explanations.`;

    const response = await fetch(
      "https://ai.gateway.lovable.dev/v1/chat/completions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${LOVABLE_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "google/gemini-2.5-flash",
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
          tools: [
            {
              type: "function",
              function: {
                name: "return_mcqs",
                description: "Return generated MCQs with full metadata",
                parameters: {
                  type: "object",
                  properties: {
                    questions: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: {
                          question: { type: "string" },
                          option_a: { type: "string" },
                          option_b: { type: "string" },
                          option_c: { type: "string" },
                          option_d: { type: "string" },
                          correct_option: {
                            type: "string",
                            enum: ["A", "B", "C", "D"],
                          },
                          explanation: { type: "string" },
                          subject: { type: "string" },
                          topic: { type: "string" },
                          topics: {
                            type: "array",
                            items: { type: "string" },
                          },
                          category: { type: "string" },
                          difficulty: {
                            type: "string",
                            enum: ["easy", "medium", "hard"],
                          },
                          tags: {
                            type: "array",
                            items: { type: "string" },
                          },
                        },
                        required: [
                          "question",
                          "option_a",
                          "option_b",
                          "option_c",
                          "option_d",
                          "correct_option",
                          "explanation",
                          "subject",
                          "topic",
                          "topics",
                          "category",
                          "difficulty",
                          "tags",
                        ],
                        additionalProperties: false,
                      },
                    },
                  },
                  required: ["questions"],
                  additionalProperties: false,
                },
              },
            },
          ],
          tool_choice: {
            type: "function",
            function: { name: "return_mcqs" },
          },
        }),
      }
    );

    if (!response.ok) {
      if (response.status === 429) {
        return new Response(
          JSON.stringify({
            error: "Rate limit exceeded. Please try again in a moment.",
          }),
          {
            status: 429,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          }
        );
      }
      if (response.status === 402) {
        return new Response(
          JSON.stringify({
            error:
              "AI usage credits exhausted. Please add credits in Settings → Workspace → Usage.",
          }),
          {
            status: 402,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          }
        );
      }
      const errText = await response.text();
      console.error("AI gateway error:", response.status, errText);
      return new Response(
        JSON.stringify({ error: `AI gateway error (${response.status})` }),
        {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    const data = await response.json();

    // Extract from tool call
    const toolCall = data.choices?.[0]?.message?.tool_calls?.[0];
    if (!toolCall?.function?.arguments) {
      // Fallback: try parsing content directly
      const content = data.choices?.[0]?.message?.content;
      if (content) {
        try {
          const parsed = JSON.parse(content);
          return new Response(JSON.stringify(parsed), {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        } catch {
          return new Response(
            JSON.stringify({ error: "Failed to parse AI response" }),
            {
              status: 500,
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            }
          );
        }
      }
      return new Response(
        JSON.stringify({ error: "No tool call in AI response" }),
        {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    const result = JSON.parse(toolCall.function.arguments);

    return new Response(JSON.stringify(result), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    console.error("generate-mcqs error:", e);
    return new Response(
      JSON.stringify({
        error: e instanceof Error ? e.message : "Unknown error",
      }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
});
