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
    const { task_type, prompt, system_prompt, force_json } = await req.json();

    const LOVABLE_API_KEY = Deno.env.get("LOVABLE_API_KEY");
    if (!LOVABLE_API_KEY) {
      throw new Error("LOVABLE_API_KEY is not configured");
    }

    if (!prompt) {
      throw new Error("prompt is required");
    }

    const messages: Array<{ role: string; content: string }> = [];

    if (system_prompt) {
      messages.push({ role: "system", content: system_prompt });
    } else {
      // Default system prompts based on task type
      const taskSystemPrompts: Record<string, string> = {
        generate_explanation:
          "You are an expert educator. Generate or improve explanations for multiple choice questions. Be detailed and clear. Return ONLY the explanation text.",
        paraphrase_stem:
          "You are an expert at paraphrasing. Rewrite question stems to be unique and clear while preserving meaning. Return ONLY a JSON object with keys: question, explanation.",
        improve_mcq:
          "You are an expert MCQ editor. Improve the question stem, options, and explanation. Return ONLY a JSON object with keys: question, option_a, option_b, option_c, option_d, correct_option, explanation.",
        improve_options:
          "You are an expert MCQ editor. Improve the answer options to have more plausible distractors. Return ONLY a JSON object with keys: option_a, option_b, option_c, option_d, correct_option.",
        improve_clarity:
          "You are a writing clarity expert. Improve the clarity and readability of the given text. Return the improved text only.",
        formatting:
          "You are a formatting expert. Fix grammatical and capitalization inconsistencies. Return ONLY a JSON object with the corrected fields.",
        expand:
          "You are an expert content writer. Expand and elaborate on the given content. Return the expanded text.",
        simplify:
          "You are an expert at simplification. Rewrite the content in simpler terms. Return the simplified text.",
        summarize:
          "You are an expert summarizer. Provide a concise summary. Return the summary text.",
        fix_grammar:
          "You are a grammar expert. Fix all grammatical errors. Return the corrected text.",
        extract_keywords:
          "You are a keyword extraction expert. Extract the most important keywords. Return a comma-separated list of keywords.",
        rewrite_academic:
          "You are an academic writing expert. Rewrite the content in formal academic style. Return the rewritten text.",
        to_notes:
          "You are a study notes creator. Convert the given MCQs into concise study notes. Return well-structured markdown notes.",
        to_blog:
          "You are a blog writer. Convert the given MCQs into an engaging blog post. Return well-structured markdown.",
        generate_mcqs:
          "You are an expert MCQ creator. Generate high-quality multiple choice questions with full metadata. Return a JSON array of MCQ objects.",
        extract_mcqs_from_image:
          "You are an expert assessment extraction engine. Extract MCQs from the provided content. Return a JSON array of MCQ objects.",
        fix_everything:
          "You are an expert MCQ editor. Keep existing valid data and generate any missing fields to create a complete MCQ. Return ONLY a JSON object with keys: question, option_a, option_b, option_c, option_d, correct_option, explanation.",
        auto_categorize:
          "You are an expert curriculum mapper. Map the provided MCQs to the best-fitting Subject, Category, and Topic based on the taxonomy list. Return ONLY a JSON array with objects containing keys: id, subject, category, topic.",
        harvest_mcqs:
          "You are an expert MCQ generator for competitive exam preparation. Given a concept, topic, or educational text, generate high-quality multiple choice questions with 4 options each. Each MCQ must have: question, option_a, option_b, option_c, option_d, correct_option (a/b/c/d), explanation, difficulty (easy/medium/hard), subject, topic, and tags (array). Return ONLY a JSON array of MCQ objects. Ensure distractors are plausible, explanations are detailed, and questions test understanding not just recall."
      };

      const defaultPrompt =
        taskSystemPrompts[task_type] ||
        "You are a helpful AI assistant. Follow the user's instructions precisely.";
      messages.push({ role: "system", content: defaultPrompt });
    }

    messages.push({ role: "user", content: prompt });

    // Choose model based on task complexity
    const heavyTasks = [
      "generate_mcqs",
      "extract_mcqs_from_image",
      "improve_mcq",
      "to_blog",
      "to_notes",
      "rewrite_academic",
      "expand",
      "fix_everything",
      "auto_categorize",
      "harvest_mcqs"
    ];
    const model = heavyTasks.includes(task_type)
      ? "google/gemini-2.5-flash"
      : "google/gemini-2.5-flash-lite";

    const body: Record<string, unknown> = {
      model,
      messages,
    };

    // For JSON tasks, use response_format
    if (force_json) {
      body.response_format = { type: "json_object" };
    }

    const response = await fetch(
      "https://ai.gateway.lovable.dev/v1/chat/completions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${LOVABLE_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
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
    const text = data.choices?.[0]?.message?.content || "";
    const tokensUsed =
      data.usage?.total_tokens ||
      data.usage?.completion_tokens ||
      Math.ceil(text.length / 4);

    return new Response(
      JSON.stringify({ text, tokens_used: tokensUsed }),
      {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (e) {
    console.error("lovable-ai error:", e);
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
