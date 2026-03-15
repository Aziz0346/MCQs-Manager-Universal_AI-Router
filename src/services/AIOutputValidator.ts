/**
 * AIOutputValidator.ts
 * 
 * Strict validation logic for AI-generated content.
 * Enforces MCQ schemas and linguistic constraints.
 */

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

export const AIOutputValidator = {
  /**
   * Validates a Single MCQ or a list of MCQs
   */
  validateMCQ(data: unknown): ValidationResult {
    const errors: string[] = [];
    const mcqs = Array.isArray(data) ? data : [data];

    mcqs.forEach((mcq, index) => {
      const prefix = mcqs.length > 1 ? `MCQ #${index + 1}: ` : '';
      
      if (!mcq.question || mcq.question.trim().length < 10) {
        errors.push(`${prefix}Question stem is missing or too short.`);
      }

      ['option_a', 'option_b', 'option_c', 'option_d'].forEach(opt => {
        if (!mcq[opt] || mcq[opt].trim().length === 0) {
          errors.push(`${prefix}Missing option: ${opt}`);
        }
      });

      if (!/^[A-D]$/i.test(mcq.correct_option)) {
        errors.push(`${prefix}Invalid correct_option. Must be A, B, C, or D.`);
      }

      if (mcq.explanation) {
        const wordCount = mcq.explanation.trim().split(/\s+/).length;
        if (wordCount < 15) {
          errors.push(`${prefix}Explanation is too short (${wordCount} words). Minimum 15.`);
        }
        if (wordCount > 100) {
          errors.push(`${prefix}Explanation is too long (${wordCount} words). Maximum 100.`);
        }
      }
    });

    return {
      valid: errors.length === 0,
      errors
    };
  },

  /**
   * Validates categorization / classification output
   */
  validateClassification(data: unknown): ValidationResult {
    const errors: string[] = [];
    const classification = data as Record<string, any>;
    if (!classification.subject && !classification.topic && !classification.category) {
      errors.push('Classification result must contain at least a subject or category.');
    }
    return { valid: errors.length === 0, errors };
  }
};
