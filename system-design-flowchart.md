# Mushroom System - System Design Flowchart

```mermaid
flowchart TD
    %% Styles
    classDef entry fill:#2f8a52,color:#ffffff,stroke:#1f6f40,stroke-width:2px
    classDef auth fill:#c9a227,color:#1d3f28,stroke:#b59405,stroke-width:2px
    classDef main fill:#d6ecdc,color:#1d3f28,stroke:#64748b,stroke-width:1px
    classDef data fill:#f4f9f5,color:#0f2417,stroke:#3d5a48,stroke-width:1px
    classDef report fill:#e0f2fe,color:#0e4f8b,stroke:#0891b2,stroke-width:1px
    classDef setting fill:#faf0ca,color:#1d3f28,stroke:#a16207,stroke-width:1px

    %% Entry Points
    Lock[Lock Screen / Auth]:::entry
    Login[POST /api/auth/login]:::entry

    %% Authentication Flow
    Lock -->|User selects + PIN| Login
    Login -->|Valid token| Dashboard[Dashboard]:::main
    Login -->|Invalid PIN| Lock[Lock Screen]:::entry
    Login -->|Rate limited| Lock[Lock Screen]:::entry

    %% Dashboard (Main Hub)
    Dashboard -->|Navigate| Chambers[Chambers Management]:::main
    Dashboard -->|Navigate| Cycles[Cycles Management]:::main
    Dashboard -->|Navigate| Production[Production]:::main
    Dashboard -->|Navigate| Inventory[Inventory]:::main
    Dashboard -->|Navigate| Sales[Sales & Invoices]:::main
    Dashboard -->|Navigate| Expenses[Expenses]:::main
    Dashboard -->|Navigate| Reports[Reports]:::main
    Dashboard -->|Navigate| Settings[Settings]:::setting
    Dashboard -->|Navigate| AiDiagnose[AI Diagnosis]:::main

    %% Chambers Management
    Chambers -->|View/Update| ChamberDetails[Chamber Details]:::main
    Chambers -->|Status Cycle| CycleStatus[Cycle Status]:::data
    ChamberDetails -->|Phase Change| ChamberPhase[Phase Control]:::main
    ChamberPhase -->|Log| ChamberHistory[Phase History]:::data

    %% Cycles Management
    Cycles -->|Create New| CycleNew[New Cycle]:::main
    Cycles -->|View Cycle| CycleView[Cycle Details]:::main
    CycleView -->|Start Cycle| CycleStart[Start Cycle]:::main
    CycleStart -->|Progress Phases| PhaseProgress[Phase Progression]:::data
    PhaseProgress -->|Advance/Delay| PhaseLog[Phase Log]:::data

    %% Production Flow
    Production -->|Record Harvest| Harvest[Harvest Record]:::main
    Harvest -->|Grade A/B/C| Grade[Grade Assignment]:::data
    Grade -->|Update Inventory| InventoryUpdate[Inventory Movement]:::data
    InventoryUpdate -->|Issue/Receive| InventoryOps[Inventory Ops]:::data

    %% Inventory Flow
    Inventory -->|View Items| InventoryItems[Inventory Items]:::main
    Inventory -->|Issue Stock| InventoryIssue[Issue Stock]:::main
    Inventory -->|Receive Stock| InventoryReceive[Receive Stock]:::main
    InventoryItems -->|Update Qty| SafetyCheck[Safety Stock Check]:::data

    %% Sales & Invoices
    Sales -->|Manage Customers| Customers[Customers]:::main
    Sales -->|Create Invoice| InvoiceNew[New Invoice]:::main
    InvoiceNew -->|Add Lines| InvoiceLines[Invoice Lines]:::data
    InvoiceLines -->|Process Payment| Payment[Payment Processing]:::data
    Payment -->|Update Status| InvoiceStatus[Invoice Status]:::data

    %% Expenses Flow
    Expenses -->|Add Expense| ExpenseNew[New Expense]:::main
    ExpenseNew -->|Approval Workflow| ExpenseApproval[Approval Flow]:::data
    ExpenseApproval -->|Approved/Rejected| ExpenseStatus[Expense Status]:::data

    %% Reports
    Reports -->|Performance Report| ReportPerf[Performance Report]:::report
    Reports -->|P&L Report| ReportPL[P&L Report]:::report
    Reports -->|Chambers Report| ReportChambers[Chambers Report]:::report
    Reports -->|Waste Report| ReportWaste[Waste Report]:::report

    %% AI Diagnosis
    AiDiagnose -->|Input Sensor Data| SensorInput[Sensor Data]:::main
    AiDiagnose -->|AI Analysis| AIAnalysis[AI Analysis]:::main
    AIAnalysis -->|Diagnosis Result| Diagnosis[Diagnosis Result]:::main

    %% Settings
    Settings -->|User Management| Users[Users]:::setting
    Settings -->|Configuration| Config[Configuration]:::setting
    Settings -->|Approval Limits| ApprovalLimits[Approval Limits]:::setting

    %% Data Layer
    subgraph Data Layer [Firestore Database]
        Direction LR
        UsersDB[Users]:::data
        CyclesDB[Cycles]:::data
        ChambersDB[Chambers]:::data
        ProductionDB[Production]:::data
        InventoryDB[Inventory]:::data
        SalesDB[Sales/Invoices]:::data
        ExpensesDB[Expenses]:::data
        ReportsDB[Reports]:::data
        AIDB[AI Diagnosis Data]:::data
    end

    %% Connections to Data Layer
    ChamberHistory -->|Writes| ChambersDB
    PhaseLog -->|Writes| CyclesDB
    Harvest -->|Writes| ProductionDB
    Grade -->|Writes| InventoryDB
    InventoryIssue -->|Writes| InventoryDB
    InventoryReceive -->|Writes| InventoryDB
    Payment -->|Writes| SalesDB
    ExpenseNew -->|Writes| ExpensesDB
    ReportPerf -->|Reads| ReportsDB
    ReportPL -->|Reads| ReportsDB
    ReportChambers -->|Reads| ReportsDB
    ReportWaste -->|Reads| ReportsDB
    AiDiagnose -->|Reads/Writes| AIDB

    %% Style applications
    class Lock,Login entry
    class Dashboard,Chambers,Cycles,Production,Inventory,Sales,Expenses, AiDiagnose,Settings main
    class ChamberDetails,CycleView,Grade,InventoryItems,InvoiceNew,InvoiceLines,ExpenseNew,ReportPerf,ReportPL,ReportChambers,ReportWaste data
    class Payment,ExpenseApproval,ExpenseStatus setting
```

**System Design Overview:**

This flowchart illustrates the Mushroom System ERP architecture for a white-button mushroom farm. The system follows an Arabic-first, RTL design with the following key components:

1. **Authentication Layer**: Lock screen → Login → Dashboard (token-based auth, no persistent sessions)
2. **Main Navigation**: Dashboard as hub connecting all modules
3. **Data Modules**: Chambers, Cycles, Production, Inventory, Sales, Expenses
4. **Reporting**: Performance, P&L, Chambers, Waste reports
5. **AI Diagnosis**: Sensor data + AI analysis for disease detection
6. **Settings**: User management and configuration

**Key Design Principles:**
- RTL Arabic interface with Cairo variable font
- Status always shown with dot + Arabic word (not color alone)
- Money in EGP piastres (integer), Western digits only
- Glove-sized touch targets (≥44px)
- One source of truth for all numbers (aggregation from single data paths)
- Offline-first with Dexie cache + delta sync