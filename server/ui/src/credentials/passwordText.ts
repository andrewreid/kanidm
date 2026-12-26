import type { TFunction } from "i18next";
import type { PasswordProblem } from "@/api/credentials";

/** What to tell the user about a password that the server refused. */
export function passwordText(problems: PasswordProblem[], t: TFunction): string {
  for (const { name, length } of problems) {
    switch (name) {
      case "tooshort":
        return t("passwordProblems.tooShort", { length });
      case "toolong":
        return t("passwordProblems.tooLong", { length });
      case "badlisted":
        return t("passwordProblems.badListed");
      case "dontreusepasswords":
        return t("passwordProblems.reused");
      default:
    }
  }
  const texts = new Map([
    ["useafewwordsavoidcommonphrases", t("passwordProblems.fewWords")],
    ["noneedforsymbolsdigitsoruppercaseletters", t("passwordProblems.noSymbols")],
    ["addanotherwordortwo", t("passwordProblems.anotherWord")],
    ["capitalizationdoesnthelpverymuch", t("passwordProblems.capitals")],
    ["alluppercaseisalmostaseasytoguessasalllowercase", t("passwordProblems.allCapitals")],
    ["reversedwordsarentmuchhardertoguess", t("passwordProblems.reversed")],
    ["predictablesubstitutionsdonthelpverymuch", t("passwordProblems.substitutions")],
    ["usealongerkeyboardpatternwithmoreturns", t("passwordProblems.longerPattern")],
    ["avoidrepeatedwordsandcharacters", t("passwordProblems.avoidRepeats")],
    ["avoidsequences", t("passwordProblems.avoidSequences")],
    ["avoidrecentyears", t("passwordProblems.avoidRecentYears")],
    ["avoidyearsthatareassociatedwithyou", t("passwordProblems.avoidYears")],
    ["avoiddatesandyearsthatareassociatedwithyou", t("passwordProblems.avoidDates")],
    ["straightrowsofkeysareeasytoguess", t("passwordProblems.rows")],
    ["shortkeyboardpatternsareeasytoguess", t("passwordProblems.shortPatterns")],
    ["repeatslikeaaaareeasytoguess", t("passwordProblems.repeats")],
    ["repeatslikeabcabcareonlyslightlyhardertoguess", t("passwordProblems.repeatedWords")],
    ["thisisatop10password", t("passwordProblems.topTen")],
    ["thisisatop100password", t("passwordProblems.topHundred")],
    ["thisisacommonpassword", t("passwordProblems.common")],
    ["thisissimilartoacommonlyusedpassword", t("passwordProblems.similar")],
    ["sequenceslikeabcareeasytoguess", t("passwordProblems.sequences")],
    ["recentyearsareeasytoguess", t("passwordProblems.recentYears")],
    ["awordbyitselfiseasytoguess", t("passwordProblems.singleWord")],
    ["datesareofteneasytoguess", t("passwordProblems.dates")],
    ["namesandsurnamesbythemselvesareeasytoguess", t("passwordProblems.names")],
    ["commonnamesandsurnamesareeasytoguess", t("passwordProblems.commonNames")],
  ]);
  // A newer server can have other names.
  const known = problems.flatMap(({ name }) => texts.get(name) ?? []);
  return [t("passwordProblems.easy"), ...known].join(" ");
}
