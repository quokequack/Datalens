from app.analyzer import DataAnalyzer
from app.reader import SpreadsheetReader
from app.service import AnalysisService


def get_analysis_service() -> AnalysisService:
    reader = SpreadsheetReader()
    analyzer = DataAnalyzer()

    return AnalysisService(reader, analyzer)
