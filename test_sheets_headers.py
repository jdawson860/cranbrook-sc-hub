import openpyxl

wb = openpyxl.load_workbook("incoming_files/6a2139d10d15166b754dd217/101b43672_ROWING-20261.xlsx")
for name in wb.sheetnames:
    sheet = wb[name]
    print(f"\nSheet: {name}")
    for i in range(1, 15):
        row_vals = [cell.value for cell in sheet[i]]
        # Filter out rows that are entirely None to make it readable
        if any(v is not None for v in row_vals):
            print(f"Row {i}: {row_vals[:12]}")
