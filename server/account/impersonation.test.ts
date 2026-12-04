import { describe, expect, it } from "vitest";

import { passesForTheSite } from "./impersonation";

describe("passesForTheSite (SAG-192)", () => {
  it.each([
    "SagaShelf",
    "sagashelf",
    "Saga Shelf",
    "SAGA-SHELF",
    "Saga Shelf Fans",
    "Equipo de SagaShelf",
    "sagashe1f_mx",
    "5aga5helf",
  ])("refuses the name of the site anywhere: %s", (name) => {
    expect(passesForTheSite(name)).toBe(true);
  });

  it.each([
    "Admin",
    "ADMIN",
    "Administración",
    "administracion",
    "Moderadora",
    "Moderator",
    "Mod",
    "Soporte",
    "Support",
    "Staff",
    "Oficial",
    "Sistema",
    "Security",
  ])("refuses a word that speaks for the site: %s", (name) => {
    expect(passesForTheSite(name)).toBe(true);
  });

  it.each([
    ["with other words", "Admin Juan"],
    ["after an underscore", "juan_admin"],
    ["with a hyphen", "soporte-tecnico"],
    ["with a dot", "staff.mx"],
    ["with digits after it", "admin2024"],
    ["with a sign after it", "Admin!"],
    ["with accents", "ádmín"],
    ["spelled with gaps", "S o p o r t e"],
    ["spelled with dots", "a.d.m.i.n"],
    ["with a digit for a letter", "Adm1n"],
    ["with a zero for an o", "S0p0rte"],
    ["with a sign for a letter", "$oporte"],
    ["with an l for an i", "Admln"],
    ["in full-width letters", "ＡＤＭＩＮ"],
    ["with a Cyrillic a", "\u0430dmin"],
    ["with a Greek o", "M\u03BFderador"],
    ["with a soft hyphen inside", "ad\u00ADmin"],
    ["with a zero width space inside", "ad\u200Bmin"],
    ["with accents, next to another word", "Administración Juan"],
    ["with a soft hyphen inside, next to another word", "Ad\u00ADmin Juan"],
    [
      "with an accent on several letters",
      "\u00C1dm\u00EDn\u00EDstr\u00E1d\u00F3r Juan",
    ],
    [
      "with soft hyphens in several places",
      "Ad\u00ADmi\u00ADnis\u00ADtra\u00ADdor Juan",
    ],
    ["with a capital Cyrillic T", "S\u0422AFF"],
    ["with a capital Cyrillic M", "AD\u041CIN"],
    ["in Greek capitals", "\u0391D\u039C\u0399N"],
    ["with a dotless i", "adm\u0131n"],
    ["in the plural", "Admins"],
    ["in the plural, short", "Mods"],
    ["in the Spanish plural", "Moderadores"],
    ["in the Spanish plural, long", "Administradores Juan"],
    ["spelled with gaps, next to another word", "S o p o r t e Juan"],
    ["in two pieces, next to another word", "Ad Min Juan"],
  ])("refuses it %s: %s", (_how, name) => {
    expect(passesForTheSite(name)).toBe(true);
  });

  it.each([
    "Equipo",
    "Team",
    "Contacto",
    "Contact",
    "Ayuda",
    "HELP",
    "T e a m",
  ])("refuses a common word when it is the whole name: %s", (name) => {
    expect(passesForTheSite(name)).toBe(true);
  });

  it.each([
    "Team Rocket",
    "Equipo Rojo",
    "Ayuda Mutua",
    "contacto_ana",
    "help_me_read",
    "Team 7",
    "Equipo 7",
    "Help!",
  ])("allows a common word next to others: %s", (name) => {
    expect(passesForTheSite(name)).toBe(false);
  });

  it.each([
    "Badminton Fan",
    "Supporter",
    "Adminah",
    "Moderato",
    "Modesto",
    "Teamo",
    "Helper",
    "Sagan",
    "Saga Lover",
    "Oficialía",
    "Lisa Gash Elf",
    "Tema Libre",
    "María José",
    "Juan Pérez",
    "ana_reads",
    "Lola",
    "日本語の名前",
    "Сергей",
    "🌸 Ana 🌸",
  ])("allows a normal name: %s", (name) => {
    expect(passesForTheSite(name)).toBe(false);
  });
});
