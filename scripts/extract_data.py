"""Ekstrak master data dari file Excel PT. Raih Bintang ke seed-data.json."""
import json
import os
import openpyxl

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(os.path.dirname(BASE), "JURNAL LAPORAN KEUANGAN PT. RAIH BINTANG.xlsx")
FORM = os.path.join(os.path.dirname(BASE), "Form Pengajuan PT. Raih Bintang.xlsx")


def clean(v):
    if v is None:
        return None
    if isinstance(v, str):
        v = v.strip()
        return v or None
    return v


def iso(v):
    if v is None:
        return None
    try:
        return v.strftime("%Y-%m-%d")
    except AttributeError:
        return None


def main():
    wb = openpyxl.load_workbook(SRC, data_only=True)
    wf = openpyxl.load_workbook(FORM, data_only=True)

    # ---------- Chart of accounts ----------
    accounts = []
    seen = set()
    for r in wf["data"].iter_rows(min_row=3, values_only=True):
        code = clean(r[1])
        if not code or not clean(r[2]):
            continue
        if code in seen:
            continue
        seen.add(code)
        accounts.append({
            "code": code,
            "name": clean(r[2]),
            "header": clean(r[3]),
            "nature": clean(r[4]),
        })

    # ---------- Employees ----------
    employees = []
    for r in wf["data"].iter_rows(min_row=3, values_only=True):
        code = clean(r[6])
        name = clean(r[7])
        category = clean(r[8])
        if code and name:
            employees.append({"code": code, "name": name, "category": category})

    # ---------- Projects ----------
    projects = []
    for r in wb["daftar proyek"].iter_rows(min_row=8, values_only=True):
        code = clean(r[2])
        if not code:
            continue
        projects.append({
            "code": code,
            "type": clean(r[3]),
            "regional": clean(r[4]),
            "year": clean(r[5]),
            "site": clean(r[9]),
            "site_id": clean(r[6]),
            "operator": clean(r[8]),
            "po_number": clean(r[10]),
            "purchase_name": clean(r[11]),
            "amount": r[17] if isinstance(r[17], (int, float)) else 0,
            "status": clean(r[23]),
        })

    # ---------- Head Office journal (real data Sep - Nov 2026) ----------
    journals = []
    for r in wb["jurnal"].iter_rows(min_row=10, values_only=True):
        date = iso(r[4])
        account = clean(r[21])
        if not date or not account:
            continue
        tanda = (clean(r[24]) or "").lower()
        debit = r[25] if isinstance(r[25], (int, float)) else 0
        credit = r[26] if isinstance(r[26], (int, float)) else 0
        if tanda == "kredit" and debit and not credit:
            debit, credit = 0, debit
        journals.append({
            "date": date,
            "account": account,
            "account_name": clean(r[22]),
            "uraian": clean(r[20]),
            "penerima_code": clean(r[7]),
            "penerima": clean(r[8]),
            "debit": debit,
            "credit": credit,
            "balance": r[27] if isinstance(r[27], (int, float)) else None,
        })

    regions = sorted({p["regional"] for p in projects if p["regional"]})

    payload = {
        "company": "PT. RAIH BINTANG",
        "tagline": "CONTINUES IMPROVEMENT",
        "accounts": accounts,
        "employees": employees,
        "projects": projects,
        "headOfficeJournals": journals,
        "projectRegions": regions,
        "formUsers": [
            {"name": "Cecep Kanda", "regional": "Jawa Barat"},
            {"name": "Andy Wilyam", "regional": "Jawa Tengah"},
            {"name": "Cecep Arip S (Asep)", "regional": "Jawa Timur"},
            {"name": "Aditya Khaerul Akmal", "regional": "Bali Nusra"},
            {"name": "Okeu Nur Andini P", "regional": "Head Office"},
        ],
    }

    out = os.path.join(BASE, "src", "seed-data.json")
    with open(out, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=1)
    print("accounts", len(accounts))
    print("employees", len(employees))
    print("projects", len(projects))
    print("journals", len(journals))
    print("project regions", len(regions), regions[:10])
    print("wrote", out, os.path.getsize(out) // 1024, "KB")


if __name__ == "__main__":
    main()
