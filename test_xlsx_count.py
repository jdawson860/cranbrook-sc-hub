import openpyxl

wb = openpyxl.load_workbook("incoming_files/6a2139d10d15166b754dd217/c8f5a7da3_RowingSC-WinterHolidays.xlsx")
sheet = wb.active
print("c8f5a7da3_RowingSC-WinterHolidays.xlsx active sheet:", sheet.title)
print("Row count:", sheet.max_row)

wb2 = openpyxl.load_workbook("incoming_files/6a2139d10d15166b754dd217/101b43672_ROWING-20261.xlsx")
for s in wb2.sheetnames:
    print(f"101b43672_ROWING-20261.xlsx Sheet {s} row count: {wb2[s].max_row}")
