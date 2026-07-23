import openpyxl

wb = openpyxl.load_workbook("incoming_files/6a2139d10d15166b754dd217/c8f5a7da3_RowingSC-WinterHolidays.xlsx")
sheet = wb["WINTER HOLIDAYS"]
for i in range(1, 15):
    row_vals = [cell.value for cell in sheet[i]]
    print(f"Row {i}: {row_vals}")
