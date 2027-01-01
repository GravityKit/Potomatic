# Changelog

## Develop

### Added

* `--fallback-model <model>`: strings the main model still gets wrong after it is asked again go once to this model, such as `gpt-5.4`. Only those strings reach it. In a test of 59 strings that `gpt-5.4-mini` got wrong on every try, `gpt-5.4` as the fallback fixed all but one, at about half the cost of sending all 59 to `gpt-5.4`.
* JSON output adds `strings_with_foreign_script` to the validation counts, and `models_used` names the fallback model when it was billed.

### Fixed

* A percent sign followed by a space and a letter, as in "100% stacked", "88% of goal" or "Show % change", was read as a placeholder such as `% s`. A correct translation that spaced it differently, such as "100 % empilé", failed the placeholder check and was left blank. In one plugin this blanked 7 to 15 strings in every language. Such a percent sign is now plain text.
* The same happened with a hyphen after the percent sign, as in Hungarian "100%-os" or Norwegian "100 %-søyler". A `-` flag now makes a placeholder only with a width, such as `%-10s`.
* A reply that stopped partway through a batch left the rest of the batch blank. The strings it left out are now asked for again: the one it stopped on alone, the rest together, so a string that trips the model fails alone.
* A translation with a word from another language in another alphabet, such as "No tienes अनुमति para editar" in Spanish or "Auswahltекст" in German, was saved as finished. Such an answer is now left blank and asked for again. Lone Greek letters such as π or μ, any alphabet the source itself uses (including letters written as HTML entities), and the alphabet a locale names, such as `uz_Cyrl`, are allowed. A translation saved by an earlier run is kept, with a warning that names it.
* A correct plural was left blank when only the plural source has a number, as in "One file" / "%d files". Languages such as Russian, Ukrainian, Croatian and French use the first form for more counts than 1, so "%d файл" is right there, but it was checked against "One file" only. The first form may now match either source.

## 1.4.0 — 2026-11-28

### Upgrade notes

* **Models that OpenAI has already shut down, or shuts down on December 11, 2026, are no longer accepted:** `gpt-4.1-nano`, `o3-mini`, `o4-mini`, `o3`, `gpt-5`, `gpt-5-mini` and `gpt-5-nano`. A configuration naming one now fails at start-up with a list of supported models.
* **Models with a later shutdown date still work and print a warning at start-up:** `gpt-4.1` and `gpt-4.1-mini` (January 14, 2027), and `gpt-5.1` and `gpt-5.4-nano` (April 1, 2027). The warning names OpenAI's replacement.
* **Models missing from the price list are now costed at the highest listed rate**, so `--max-cost` stops early rather than late. Previously they were costed at `gpt-5.4-mini`'s rate, below most current models.

### Fixed

* A model reply that could not be cleanly unwrapped saved Potomatic's own batch markup, such as `<t i="15">`, into the `.po` file while the run reported success. Such a translation is now left blank, named in a warning and counted as failed, so the run exits `1` and the next run translates it again. It is not retried within the same run.
* A reply wrapped in an outer tag such as `<translations>` was misread, putting the first string's own `<t i="1">` tag into its translation. Only a real `<t>` tag now starts a translation.
* `--dry-run` wrote "[DRY RUN] Would translate" placeholders into every output `.po` file and created files for locales that had none, including when the target language matched the source or nothing needed translating. A dry run now writes no `.po` file.
* `.po` files that 1.3.0 saved with dry-run placeholders or batch markup are repaired on the next run, which drops those translations and translates the strings again. Run with `-v 2` to see which strings were dropped. Previously a placeholder survived for any string that run did not translate, and leaked markup was kept as a finished translation.
* A plural translation in which one form failed the placeholder check was saved with that form empty and counted as translated, so the run reported success and later runs never filled it. WordPress shows such an entry in the wrong form for some counts, never in English. The whole entry is now left blank and counted as failed, and a saved entry with an empty form is translated again in full on the next run.
* With `--use-dictionary`, a batch that matched a dictionary term sent its strings in an earlier message and ended on a message that only said "Now translate the actual strings:". `gpt-5.4-mini`, the default model, then replied with nothing or asked for the strings, so every string in the batch failed. The dictionary is now shown first as a finished example, and the last message holds the strings to translate.
* Requests timed out after 60 seconds, which is shorter than slower models need for large batches. With `gpt-6.1-terra` and `--batch-size 100`, an Arabic batch timed out on all four attempts and its 100 strings failed. The default timeout is now 180 seconds.
* In languages with a single plural form, such as Japanese, Chinese and Korean, that form was checked against the singular source. For "One file" / "%d files", the correct "%d個のファイル" was rejected on every run, and a translation without the number was accepted. That form is used for every count, so it is now checked against the plural source.
* Dry-run cost lines printed costs as `$$0.0004`.
* The JSON report gave every language a `duration_ms` of `0`, and listed a `temperature` for models that are never sent one. It now reports each language's real duration, and `null` for the temperature of those models.

### Changed

* OpenAI models and prices updated to November 2026. Added `gpt-6-luna`, `gpt-6-sol`, `gpt-6-astra`, `gpt-6.1-terra`, `gpt-6.1-sol`, `gpt-6.2-sol` and `gpt-6.2-astra`. The GPT-5.6 prices drop to OpenAI's current rates.
* A dated model name such as `gpt-5.4-mini-2026-03-17` is accepted and priced as the listed model, without `--allow-unknown-model`.
* JSON output adds `strings_with_leaked_markup` to the validation counts, and the console summary reports "strings with leftover batch markup".

## 1.3.0 — 2026-07-28

### Upgrade notes

No flags, environment variables or model names were removed, but three behaviours change:

* **A partly translated run now exits `1` instead of `0`.** Previously only a run with no successful translations at all failed, so a `.po` with untranslated strings still reported success. Check any pipeline that treats a non-zero exit as fatal.
* **The default model is now `gpt-5.4-mini`.** Output and per-token rates both change: against this pricing table, input is 87.5% higher and output 181.25% higher. Pin the previous behaviour with `--model gpt-4.1-mini` or `MODEL=gpt-4.1-mini`.
* **GPT-5 models now work.** A configuration naming one previously failed every request; it will now do real, billable work.

### Added

* `--allow-unknown-model` (or `ALLOW_UNKNOWN_MODEL=true`) accepts a model that is not in the pricing catalogue, costed at the fallback rate. Without it, a model missing from `config/openai-pricing.json` is rejected, which would otherwise mean waiting for a release to use a newly published model.

### Fixed

* GPT-5 models could not be used at all. Every request sent `max_tokens`, which the GPT-5 and o-series families reject. Requests now send `max_completion_tokens` for those models and keep `max_tokens` for the supported GPT-4.1 models.
* `temperature` is now omitted for models that accept only the default value (the GPT-5.6 and GPT-5.5 families, the GPT-5 base family, and the o-series), which previously failed the request outright.
* Reasoning models were starved of completion budget. The token limit was sized from estimated visible output, but on the `max_completion_tokens` path that same limit also pays for hidden reasoning, which is largely fixed rather than proportional to the batch. Small batches therefore truncated: in our tested configurations `gpt-5-nano` and `gpt-5-mini` failed every run at batch sizes 1 to 5 while batches of 10 or more succeeded. Those models now get a flat headroom allowance. Raising the limit is not prepaid, though any extra tokens a model does generate are billable.
* A truncated response was parsed as zero translations and written out as blank strings while the run reported success. Truncation is now detected via `finish_reason` and fails the batch without retrying, since an unchanged retry is unlikely to help and incurs another charge.
* Potomatic's parser required an exact `<f0>` tag, so a malformed opening tag such as `<f0">` sent the entry down the singular path and blanked every plural form, shipping it untranslated. Form tags are now matched tolerantly while still requiring the tag name to end, so `<f10>` is not read as form 1 and `<f0evil>` is not read as form 0.
* Token counting fell back to a rough `length / 4` estimate for GPT-5 names that tiktoken does not recognise. It now falls back to the `o200k_base` encoding those models use, which matches the API's own token accounting exactly in our tests.
* Token encoders were rebuilt after every successfully returned response, costing roughly 60 ms each. They are now created once per model and shared.
* `--temperature 0` and `TEMPERATURE=0` were silently replaced by the default, because zero was treated as unset.
* The A/B prompt tool crashed with `translations.map is not a function` on every run, because it treated the `{ translations, validationStats }` object returned by `parseXmlResponse()` as an array.

### Changed

* Documentation no longer describes providers other than OpenAI. The README and `.env.example` advertised Gemini and Anthropic keys with automatic provider detection, but `--provider gemini` fails outright and a `GEMINI_API_KEY` was only ever used as an OpenAI key. The `--provider` flag still works for `openai` and is now hidden from `--help` until there is a second provider to choose.
* OpenAI models and pricing updated to July 2026, adding the GPT-5.6 (Sol, Terra, Luna) and GPT-5.5 tiers.
* The model catalogue lists only models the chat completions endpoint serves, which excludes the `-pro` tiers. None of them were listed in 1.2.0, so no existing configuration is affected.
* `tiktoken` updated to 1.0.22, which recognises more model names directly. Counts are unchanged, since every name it knows resolves to the same `o200k_base` encoding used for the rest.
* The `ab-prompt-test` npm script has been removed. `tools/` is not published, so the script pointed at a file that was never in the package; run `node tools/ab-prompt-test` from a checkout instead.
* A batch that failed after being billed now reports what it cost instead of zero, so `--max-cost` accounts for it, and the failure message states the number of attempts actually made.
* The A/B prompt tool no longer hardcodes its two models, which were outside the supported catalogue. Models, temperatures and target language are set with `AB_MODEL_A`, `AB_MODEL_B`, `AB_TEMP_A`, `AB_TEMP_B` and `AB_LANG`.

## 1.2.0 — 2026-04-06

### Fixed

* Output directory was not being created when saving .po files if it didn't exist.

### Added

* Post-translation validation that catches placeholder mismatches, non-breaking space issues, and plural form errors - blanking bad translations for automatic retry.
* New `--extra-prompt-path` CLI flag to append domain-specific prompt content without replacing the base prompt.
* Language-specific plural form guidance in the default prompt (Arabic 6-form, Russian 3-form, French 2-form, Japanese 1-form).
* XML source elements now include a `placeholders` attribute listing expected placeholders for LLM verification.

### Changed

* Update OpenAI models and pricing to April 2026.
* Default model changed from `gpt-4o-mini` to `gpt-4.1-mini`.
* Hardened default prompt with explicit negative examples for placeholder preservation.
* Blanked translation details now logged at warn level instead of debug.

## 1.1.0 — 2025-11-12

### Fixed

* Fix plural-form translations in languages with complex rules (e.g., Arabic, Russian,).
* Treat environment variables such as `FORCE_TRANSLATE=false` correctly instead of interpreting them as `true`.
* Ensure configuration files are detected when running Potomatic from paths containing spaces (such as `~/Local Sites/`) and on Windows systems.

### Added

* Support multiple API key formats (`OPENAI_API_KEY`, `POTOMATIC_OPENAI_API_KEY`, etc.) with automatic provider detection based on the key name.
* Add CLI options `--prompt-file-path` and `--po-header-template-path` to customize the locations of translation prompt and header template files.

### Changed

* Update OpenAI pricing data to reflect current model costs (November 2025).

## 1.0.1 — 2025-06-27

* Version bump for [npm release](https://www.npmjs.com/package/potomatic).

## 1.0.0 — 2025-06-27

* Initial release.
