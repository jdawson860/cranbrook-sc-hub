import openpyxl
import os

files = [
    "incoming_files/6a2139d10d15166b754dd217/101b43672_ROWING-20261.xlsx",
    "incoming_files/6a2139d10d15166b754dd217/c8f5a7da3_RowingSC-WinterHolidays.xlsx"
]

for f in files:
    if os.path.exists(f):
        wb = openpyxl.load_workbook(f, read_only=True)
        print(f"File: {f}")
        print(f"  Sheets: {wb.sheetnames}")
    else:
        print(f"File not found: {f}")
